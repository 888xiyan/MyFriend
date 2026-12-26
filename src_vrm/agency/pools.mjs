/**
 * Agency 资源池与并发信号量管理。
 *
 * 管理 fast / slow / tts / encoder 多实例池：
 * - allowConcurrent / maxConcurrency / timeoutMs / enabled / tags
 * - active / queueDepth / lastError / lastLatencyMs
 * - acquire() 支持立即返回 busy 或按超时排队
 */

export const POOL_NAMES = Object.freeze(['fast', 'slow', 'tts', 'encoder']);

export class ResourcePoolManager {
  constructor(poolsConfig = {}) {
    this.pools = new Map(); // poolName -> Map<instanceId, entry>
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

  snapshot() {
    const out = {};
    for (const poolName of POOL_NAMES) {
      out[poolName] = this.listInstances(poolName).map((e) => ({
        id: e.id,
        type: e.type,
        enabled: e.enabled,
        allowConcurrent: e.allowConcurrent,
        maxConcurrency: e.maxConcurrency,
        active: e.active,
        queueDepth: e.waiters.length,
        timeoutMs: e.timeoutMs,
        tags: [...e.tags],
        lastError: e.lastError,
        lastLatencyMs: e.lastLatencyMs,
      }));
    }
    return out;
  }
}
