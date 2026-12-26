/**
 * Agency 演员 Preflight 校验器。
 *
 * 严格区分 health 态：
 * - valid:    契约与声明资产全部通过
 * - degraded: 契约与骨架合法，但部分可选资产缺失（允许显式 fallback 接单）
 * - invalid:  actor.json 缺失/损坏、路径穿越、骨架哈希或采样率不匹配、违规自定义代码（禁止接单）
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { EXPECTED_SKELETON_HASH, SAMPLE_RATE_HZ } from '../assets/schema.mjs';

function isSafeChildPath(rootDir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim()) return false;
  const normalizedRoot = resolve(rootDir);
  const resolvedTarget = resolve(normalizedRoot, relativePath);
  return resolvedTarget === normalizedRoot || resolvedTarget.startsWith(normalizedRoot + sep);
}

export function preflightActor(actorDir, {
  expectedSkeletonHash = EXPECTED_SKELETON_HASH,
  expectedSampleRateHz = SAMPLE_RATE_HZ,
  allowCustomCode = false,
} = {}) {
  const checks = [];
  const addCheck = (name, ok, severity, detail = '') => {
    checks.push({ name, ok, severity, detail });
  };

  const manifestPath = resolve(actorDir, 'actor.json');
  if (!existsSync(manifestPath)) {
    addCheck('manifest_exists', false, 'error', 'actor.json missing');
    return { health: 'invalid', manifest: null, checks };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    addCheck('manifest_json', true, 'info', 'parsed');
  } catch (err) {
    addCheck('manifest_json', false, 'error', err?.message ?? 'invalid JSON');
    return { health: 'invalid', manifest: null, checks };
  }

  if (!manifest?.actor_id || !manifest?.version) {
    addCheck('identity_fields', false, 'error', 'actor_id and version are required');
  } else {
    addCheck('identity_fields', true, 'info', `${manifest.actor_id}@${manifest.version}`);
  }

  if (manifest.sample_rate_hz !== expectedSampleRateHz) {
    addCheck('sample_rate_hz', false, 'error', `expected ${expectedSampleRateHz}, got ${manifest.sample_rate_hz}`);
  } else {
    addCheck('sample_rate_hz', true, 'info', `${manifest.sample_rate_hz}Hz`);
  }

  if (manifest.skeleton_hash !== expectedSkeletonHash) {
    addCheck('skeleton_hash', false, 'error', `expected ${expectedSkeletonHash}, got ${manifest.skeleton_hash}`);
  } else {
    addCheck('skeleton_hash', true, 'info', manifest.skeleton_hash);
  }

  // 安全门控：默认禁止第三方自定义可执行代码
  if (manifest.intent_parser?.mode === 'custom_code' && !allowCustomCode) {
    addCheck('custom_code_policy', false, 'error', 'custom_code parser blocked by security.allow_custom_code=false');
  } else {
    addCheck('custom_code_policy', true, 'info', manifest.intent_parser?.mode ?? 'pool');
  }

  // 路径穿越检查与可选资产存在性探测
  const assets = manifest.assets && typeof manifest.assets === 'object' ? manifest.assets : {};
  for (const [key, relPath] of Object.entries(assets)) {
    if (!relPath) continue;
    if (!isSafeChildPath(actorDir, relPath)) {
      addCheck(`asset_path_${key}`, false, 'error', `path traversal blocked: ${relPath}`);
      continue;
    }
    const abs = resolve(actorDir, relPath);
    if (existsSync(abs)) {
      addCheck(`asset_${key}`, true, 'info', relPath);
    } else {
      addCheck(`asset_${key}`, false, 'warn', `optional asset missing: ${relPath}`);
    }
  }

  const hasError = checks.some((c) => !c.ok && c.severity === 'error');
  const hasWarn = checks.some((c) => !c.ok && c.severity === 'warn');
  const health = hasError ? 'invalid' : (hasWarn ? 'degraded' : 'valid');

  return { health, manifest, checks };
}
