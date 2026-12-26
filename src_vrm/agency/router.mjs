/**
 * Agency 有序路由器（First-Match + Fallback 链 + Dry-run Explain）。
 *
 * 不使用任意脚本 DSL，保证每次路由结果完全可预测、可解释。
 */

import { POOL_NAMES } from './pools.mjs';

function matchesRule(match = {}, req = {}) {
  for (const [k, expected] of Object.entries(match)) {
    if (expected === undefined || expected === null) continue;
    if (k === 'tags' && Array.isArray(expected)) {
      const reqTags = Array.isArray(req.tags) ? req.tags : [];
      if (!expected.every((t) => reqTags.includes(t))) return false;
      continue;
    }
    if (req[k] !== expected) return false;
  }
  return true;
}

export class OrderedRouter {
  constructor({ routesConfig = {}, poolManager }) {
    this.routesConfig = routesConfig;
    this.poolManager = poolManager;
  }

  /**
   * Dry-run 路由解释：返回命中规则 ID、各池候选跳过原因及最终选中实例。
   * @param {object} request - { actor_id?, version?, operation?, complexity?, tags?, preferred_tags? }
   */
  explain(request = {}) {
    const req = request && typeof request === 'object' ? request : {};
    const rules = Array.isArray(this.routesConfig?.rules) ? this.routesConfig.rules : [];

    let matchedRuleId = 'default';
    let selectMap = this.routesConfig?.default ?? {};

    for (const rule of rules) {
      if (matchesRule(rule?.match, req)) {
        matchedRuleId = rule.id ?? 'unnamed-rule';
        selectMap = rule.select ?? {};
        break;
      }
    }

    const requiredTags = Array.isArray(req.required_tags) ? req.required_tags : [];
    const selected = {};
    const pools = {};

    for (const poolName of POOL_NAMES) {
      const candidateIds = Array.isArray(selectMap?.[poolName]) ? selectMap[poolName] : [];
      const trace = [];
      let chosen = null;

      for (const id of candidateIds) {
        const inst = this.poolManager?.getInstance(poolName, id);
        if (!inst) {
          trace.push({ id, ok: false, reason: 'not_found' });
          continue;
        }
        if (!inst.enabled) {
          trace.push({ id, ok: false, reason: 'disabled' });
          continue;
        }
        if (requiredTags.length > 0 && !requiredTags.every((t) => inst.tags.includes(t))) {
          trace.push({ id, ok: false, reason: 'tag_mismatch' });
          continue;
        }
        if (inst.active >= inst.maxConcurrency) {
          trace.push({ id, ok: false, reason: 'pool_full' });
          continue;
        }
        if (!chosen) {
          chosen = id;
          trace.push({ id, ok: true, reason: 'selected' });
        } else {
          trace.push({ id, ok: true, reason: 'fallback_standby' });
        }
      }

      selected[poolName] = chosen;
      pools[poolName] = {
        candidates: candidateIds,
        selected: chosen,
        trace,
      };
    }

    return {
      ok: true,
      matched_rule_id: matchedRuleId,
      selected,
      pools,
    };
  }
}
