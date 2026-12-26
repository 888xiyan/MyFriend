/**
 * Agency 资源池与并发信号量管理。
 *
 * 管理 fast / slow / tts / encoder 多实例池：
 * - allowConcurrent / maxConcurrency / timeoutMs / enabled / tags
 * - active / queueDepth / lastError / lastLatencyMs
 * - acquire() 支持立即返回 busy 或按超时排队
 */

export const POOL_NAMES = Object.freeze(['fast', 'slow', 'tts', 'encoder']);

/** 平台已准备好的 TTS 与意图解析器预设（目前仅允许从中选择：edge / det-2d） */
export const PLATFORM_PRESETS = Object.freeze({
  tts: Object.freeze([
    { preset_id: 'edge', label: 'edge', type: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural', tags: ['cloud', 'chinese'], timeoutMs: 8000, maxConcurrency: 2 },
  ]),
  encoder: Object.freeze([
    { preset_id: 'det-2d', label: 'det-2d', type: 'deterministic-24d', tags: ['local'], timeoutMs: 50, maxConcurrency: 16 },
  ]),
});

export class ResourcePoolManager {
  constructor(poolsConfig = {}) {
    this.pools = new Map(); // poolName -> Map<instanceId, entry>
    this.runtimeSecrets = new Map(); // `${poolName}:${instanceId}` -> apiKey (仅内存持有，严禁落盘/回显)
    this.leaseSeq = 0;
    this.activeLeases = new Map(); // leaseId -> { poolName, instanceId, released, startedAt }
    this.load(poolsConfig);
  }

  load(poolsConfig = {}) {
    this.pools.clear();
    for (const poolName of POOL_NAMES) {
      const map = new Map();
      const items = Array.isArray(poolsConfig?.[poolName]) ? poolsConfig[poolName] : [];
      for (const raw of items) {
        if (!raw || !raw.id) continue;
        const allowConcurrent = raw.allowConcurrent !== false;
        const maxConcurrency = allowConcurrent
          ? Math.max(1, Math.floor(Number(raw.maxConcurrency) || 1))
          : 1;
        map.set(raw.id, {
          id: String(raw.id),
          pool: poolName,
          type: String(raw.type ?? 'generic'),
          enabled: raw.enabled !== false,
          allowConcurrent,
          maxConcurrency,
          timeoutMs: Math.max(50, Math.floor(Number(raw.timeoutMs) || 5000)),
          url: raw.url ?? null,
          model: raw.model ?? null,
          voice: raw.voice ?? null,
          apiKeyEnv: raw.apiKeyEnv ?? null,
          tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
          active: 0,
          waiters: [],
          lastError: null,
          lastLatencyMs: null,
        });
      }
      this.pools.set(poolName, map);
    }
  }

  getInstance(poolName, instanceId) {
    return this.pools.get(poolName)?.get(instanceId) ?? null;
  }

  listInstances(poolName) {
    const map = this.pools.get(poolName);
    return map ? [...map.values()] : [];
  }

  hasCapacity(poolName, instanceId) {
    const entry = this.getInstance(poolName, instanceId);
    if (!entry || !entry.enabled) return false;
    return entry.active < entry.maxConcurrency;
  }

  /** 运行期动态更新资源池实例配置（启用开关 / 并发上限 / 超时） */
  updateInstance(poolName, instanceId, patch = {}) {
    const entry = this.getInstance(poolName, instanceId);
    if (!entry) return { ok: false, reason: 'not_found' };
    if (typeof patch.enabled === 'boolean') entry.enabled = patch.enabled;
    if (typeof patch.allowConcurrent === 'boolean') entry.allowConcurrent = patch.allowConcurrent;
    if (Number.isFinite(patch.maxConcurrency)) {
      entry.maxConcurrency = entry.allowConcurrent
        ? Math.max(1, Math.floor(patch.maxConcurrency))
        : 1;
    } else if (!entry.allowConcurrent) {
      entry.maxConcurrency = 1;
    }
    if (Number.isFinite(patch.timeoutMs)) {
      entry.timeoutMs = Math.max(50, Math.floor(patch.timeoutMs));
    }
    while (entry.enabled && entry.active < entry.maxConcurrency && entry.waiters.length > 0) {
      const next = entry.waiters.shift();
      next.resolve({ ok: true, lease: this.#grant(entry) });
    }
    return {
      ok: true,
      instance: {
        id: entry.id,
        pool: entry.pool,
        type: entry.type,
        enabled: entry.enabled,
        allowConcurrent: entry.allowConcurrent,
        maxConcurrency: entry.maxConcurrency,
        active: entry.active,
        queueDepth: entry.waiters.length,
        timeoutMs: entry.timeoutMs,
        tags: [...entry.tags],
        lastError: entry.lastError,
        lastLatencyMs: entry.lastLatencyMs,
      },
    };
  }

  /**
   * 尝试获取某个池实例的一个并发名额。
   * wait=false 时满载直接返回 { ok: false, reason: 'pool_full' }；
   * wait=true 时排队等待直到释放、超时或 AbortSignal 触发。
   */
  acquire(poolName, instanceId, { wait = false, timeoutMs = null, signal = null } = {}) {
    const entry = this.getInstance(poolName, instanceId);
    if (!entry) return Promise.resolve({ ok: false, reason: 'not_found' });
    if (!entry.enabled) return Promise.resolve({ ok: false, reason: 'disabled' });
    if (signal?.aborted) return Promise.resolve({ ok: false, reason: 'aborted' });

    if (entry.active < entry.maxConcurrency) {
      return Promise.resolve({ ok: true, lease: this.#grant(entry) });
    }

    if (!wait) {
      return Promise.resolve({ ok: false, reason: 'pool_full' });
    }

    const waitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : entry.timeoutMs;
    return new Promise((resolveWait) => {
      const waiter = {
        timer: null,
        onAbort: null,
        resolve: (result) => {
          if (waiter.timer) clearTimeout(waiter.timer);
          if (waiter.onAbort && signal) signal.removeEventListener('abort', waiter.onAbort);
          resolveWait(result);
        },
      };

      waiter.onAbort = () => {
        const idx = entry.waiters.indexOf(waiter);
        if (idx >= 0) entry.waiters.splice(idx, 1);
        waiter.resolve({ ok: false, reason: 'aborted' });
      };
      waiter.timer = setTimeout(() => {
        const idx = entry.waiters.indexOf(waiter);
        if (idx >= 0) entry.waiters.splice(idx, 1);
        waiter.resolve({ ok: false, reason: 'timeout' });
      }, waitMs);
      waiter.timer.unref?.();

      if (signal) signal.addEventListener('abort', waiter.onAbort, { once: true });
      entry.waiters.push(waiter);
    });
  }

  #grant(entry) {
    entry.active += 1;
    this.leaseSeq += 1;
    const leaseId = `lease_${this.leaseSeq}`;
    const record = {
      leaseId,
      pool: entry.pool,
      instanceId: entry.id,
      startedAt: Date.now(),
      released: false,
    };
    this.activeLeases.set(leaseId, record);
    return {
      ...record,
      release: (meta = {}) => this.release(leaseId, meta),
    };
  }

  release(leaseOrId, { error = null, latencyMs = null } = {}) {
    const leaseId = typeof leaseOrId === 'string' ? leaseOrId : leaseOrId?.leaseId;
    if (!leaseId) return false;
    const record = this.activeLeases.get(leaseId);
    if (!record || record.released) return false;
    record.released = true;
    this.activeLeases.delete(leaseId);

    const entry = this.getInstance(record.pool, record.instanceId);
    if (!entry) return true;
    entry.active = Math.max(0, entry.active - 1);
    entry.lastLatencyMs = Number.isFinite(latencyMs) ? latencyMs : Date.now() - record.startedAt;
    if (error) entry.lastError = String(error);

    while (entry.enabled && entry.active < entry.maxConcurrency && entry.waiters.length > 0) {
      const next = entry.waiters.shift();
      next.resolve({ ok: true, lease: this.#grant(entry) });
    }
    return true;
  }

  /**
   * 新增资源实例：
   * - fast / slow：支持填 URL 与 API Key（Key 仅存入内存 runtimeSecrets，不回显）
   * - tts / encoder：目前仅允许从 PLATFORM_PRESETS 选择平台已准备好的资源
   */
  addInstance(poolName, spec = {}) {
    if (!POOL_NAMES.includes(poolName)) {
      return { ok: false, status: 400, error: `未知资源池: ${poolName}` };
    }
    const map = this.pools.get(poolName);
    const id = String(spec.id ?? '').trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) {
      return { ok: false, status: 400, error: '资源 ID 仅支持字母、数字、点、短横线、下划线' };
    }
    if (map.has(id)) {
      return { ok: false, status: 409, error: `资源 ${poolName}/${id} 已存在` };
    }

    let entry;
    if (poolName === 'tts' || poolName === 'encoder') {
      const presets = PLATFORM_PRESETS[poolName] ?? [];
      const preset = presets.find((p) => p.preset_id === spec.preset_id);
      if (!preset) {
        return { ok: false, status: 400, error: `${poolName} 池目前仅支持选择平台已准备好的预设` };
      }
      const maxConcurrency = Math.max(1, Math.floor(Number(spec.maxConcurrency) || preset.maxConcurrency));
      entry = {
        id,
        pool: poolName,
        type: preset.type,
        enabled: spec.enabled !== false,
        allowConcurrent: maxConcurrency > 1,
        maxConcurrency,
        timeoutMs: Math.max(50, Math.floor(Number(spec.timeoutMs) || preset.timeoutMs)),
        url: null,
        voice: preset.voice ?? null,
        apiKeyEnv: null,
        preset_id: preset.preset_id,
        tags: [...preset.tags],
        active: 0,
        waiters: [],
        lastError: null,
        lastLatencyMs: null,
      };
    } else {
      const url = String(spec.url ?? '').trim();
      if (!url || !/^https?:\/\//.test(url)) {
        return { ok: false, status: 400, error: '快/慢思考资源需要填写有效的 http(s):// URL' };
      }
      const maxConcurrency = Math.max(1, Math.floor(Number(spec.maxConcurrency) || 2));
      entry = {
        id,
        pool: poolName,
        type: String(spec.type ?? 'openai-compat'),
        enabled: spec.enabled !== false,
        allowConcurrent: maxConcurrency > 1,
        maxConcurrency,
        timeoutMs: Math.max(100, Math.floor(Number(spec.timeoutMs) || (poolName === 'fast' ? 2000 : 12000))),
        url,
        model: spec.model ? String(spec.model).trim() : null,
        voice: null,
        apiKeyEnv: spec.apiKeyEnv ? String(spec.apiKeyEnv).trim() : null,
        tags: Array.isArray(spec.tags)
          ? spec.tags.map((t) => String(t).trim()).filter(Boolean)
          : String(spec.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
        active: 0,
        waiters: [],
        lastError: null,
        lastLatencyMs: null,
      };
      if (spec.apiKey && String(spec.apiKey).trim()) {
        this.runtimeSecrets.set(`${poolName}:${id}`, String(spec.apiKey).trim());
      }
    }

    map.set(id, entry);
    return {
      ok: true,
      status: 201,
      instance: this.#formatInstance(entry),
    };
  }

  /** 删除指定资源实例：仅当 active === 0 且无排队等待时允许删除 */
  removeInstance(poolName, instanceId) {
    if (!POOL_NAMES.includes(poolName)) {
      return { ok: false, status: 400, error: `未知资源池: ${poolName}` };
    }
    const map = this.pools.get(poolName);
    const entry = map?.get(instanceId);
    if (!entry) {
      return { ok: false, status: 404, error: `资源 ${poolName}/${instanceId} 不存在` };
    }
    if (entry.active > 0 || entry.waiters.length > 0) {
      return {
        ok: false,
        status: 409,
        error: `资源 ${poolName}/${instanceId} 当前占用中 (${entry.active}/${entry.maxConcurrency})，无法删除`,
      };
    }
    map.delete(instanceId);
    this.runtimeSecrets.delete(`${poolName}:${instanceId}`);
    return { ok: true, status: 200, deleted: { pool: poolName, id: instanceId } };
  }

  #formatInstance(e) {
    const hasApiKey = this.runtimeSecrets.has(`${e.pool}:${e.id}`) ||
      Boolean(e.apiKeyEnv && process.env[e.apiKeyEnv]);
    return {
      id: e.id,
      pool: e.pool,
      type: e.type,
      enabled: e.enabled,
      allowConcurrent: e.allowConcurrent,
      maxConcurrency: e.maxConcurrency,
      active: e.active,
      queueDepth: e.waiters.length,
      timeoutMs: e.timeoutMs,
      url: e.url ?? null,
      model: e.model ?? null,
      voice: e.voice ?? null,
      hasApiKey,
      tags: [...e.tags],
      lastError: e.lastError,
      lastLatencyMs: e.lastLatencyMs,
    };
  }

  snapshot() {
    const out = {};
    for (const poolName of POOL_NAMES) {
      out[poolName] = this.listInstances(poolName).map((e) => this.#formatInstance(e));
    }
    return out;
  }
}
