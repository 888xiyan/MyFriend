/**
 * Agency 演员花名册（多版本共存 + Preflight 校验 + 正交健康态/工位态）。
 *
 * 每个 actor@version 维护两个正交字段：
 * - health:     valid | degraded | invalid（invalid 禁止接单）
 * - work_state: idle | working | busy | cooldown
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { preflightActor } from './preflight.mjs';

export function makeActorKey(actorId, version) {
  return `${actorId}@${version}`;
}

export class ActorRegistry {
  constructor({ actorsRoot, allowCustomCode = false } = {}) {
    this.actorsRoot = actorsRoot ? resolve(actorsRoot) : null;
    this.allowCustomCode = Boolean(allowCustomCode);
    this.entries = new Map(); // actor@version -> entry
  }

  /** 扫描 actors/<actor_id>/<version>/ 目录，保留已在岗（working）的版本不被热覆盖 */
  scan(actorsRoot = this.actorsRoot) {
    if (!actorsRoot || !existsSync(actorsRoot)) return [];
    this.actorsRoot = resolve(actorsRoot);
    const seen = new Set();

    for (const actorId of readdirSync(this.actorsRoot)) {
      const actorBase = join(this.actorsRoot, actorId);
      if (!statSync(actorBase).isDirectory()) continue;

      for (const version of readdirSync(actorBase)) {
        const versionDir = join(actorBase, version);
        if (!statSync(versionDir).isDirectory()) continue;

        const key = makeActorKey(actorId, version);
        seen.add(key);

        const existing = this.entries.get(key);
        if (existing && existing.work_state === 'working') {
          // 红线：禁止热覆盖在岗版本
          continue;
        }

        const result = preflightActor(versionDir, { allowCustomCode: this.allowCustomCode });
        this.entries.set(key, {
          key,
          actor_id: result.manifest?.actor_id ?? actorId,
          version: result.manifest?.version ?? version,
          display_name: result.manifest?.display_name ?? actorId,
          dir: versionDir,
          manifest: result.manifest,
          health: result.health,
          checks: result.checks,
          work_state: existing?.work_state ?? 'idle',
          occupancy: existing?.occupancy ?? null,
        });
      }
    }

    return this.list();
  }

  get(actorKey) {
    return this.entries.get(actorKey) ?? null;
  }

  /** 根据 actor_id（可选 version）解析具体演员条目；未指定 version 时取最新非 invalid 版本 */
  resolve(actorIdOrKey, version = null) {
    if (!actorIdOrKey) return null;
    if (actorIdOrKey.includes('@')) {
      return this.entries.get(actorIdOrKey) ?? null;
    }
    if (version) {
      return this.entries.get(makeActorKey(actorIdOrKey, version)) ?? null;
    }
    const candidates = [...this.entries.values()]
      .filter((e) => e.actor_id === actorIdOrKey)
      .sort((a, b) => b.version.localeCompare(a.version));
    return candidates.find((c) => c.health !== 'invalid') ?? candidates[0] ?? null;
  }

  /** 锁定某演员工位进入 working 状态 */
  claim(actorKey, occupancy = {}) {
    const entry = this.entries.get(actorKey);
    if (!entry) return { ok: false, reason: 'actor_not_found' };
    if (entry.health === 'invalid') return { ok: false, reason: 'actor_invalid' };
    if (entry.work_state === 'working' || entry.work_state === 'busy') {
      return { ok: false, reason: 'actor_busy', holder: entry.occupancy };
    }
    entry.work_state = 'working';
    entry.occupancy = {
      owner_type: occupancy.owner_type ?? 'internal_preview',
      job_id: occupancy.job_id ?? null,
      worker_pid: occupancy.worker_pid ?? null,
      worker_endpoint: occupancy.worker_endpoint ?? null,
      last_heartbeat_ms: occupancy.last_heartbeat_ms ?? Date.now(),
      auto_destroy_ms: occupancy.auto_destroy_ms ?? 60000,
    };
    return { ok: true, entry };
  }

  release(actorKey, { jobId = null } = {}) {
    const entry = this.entries.get(actorKey);
    if (!entry) return false;
    if (jobId && entry.occupancy?.job_id && entry.occupancy.job_id !== jobId) return false;
    entry.work_state = 'idle';
    entry.occupancy = null;
    return true;
  }

  list() {
    return [...this.entries.values()].map((e) => ({
      key: e.key,
      actor_id: e.actor_id,
      version: e.version,
      display_name: e.display_name,
      health: e.health,
      work_state: e.work_state,
      occupancy: e.occupancy ? { ...e.occupancy } : null,
      skeleton_hash: e.manifest?.skeleton_hash ?? null,
      sample_rate_hz: e.manifest?.sample_rate_hz ?? null,
      capabilities: e.manifest?.capabilities ?? null,
      checks: e.checks,
    }));
  }
}
