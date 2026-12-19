/**
 * 第 2 层：网关与编排层 — llama-server 进程生命周期（健康探测 / 预热 / 保活 / 空闲释放）。
 */

export class LLMProcessLifecycle {
  constructor({
    idleReleaseMs = 5 * 60 * 1000,
    onWarm = null,
    onRelease = null,
    onHealth = null,
  } = {}) {
    this.idleReleaseMs = idleReleaseMs;
    this.onWarm = onWarm;
    this.onRelease = onRelease;
    this.onHealth = onHealth;
    this.state = 'cold'; // cold | warming | ready | released
    this.lastActiveAt = 0;
    this.lastHealth = null;
    this.lastError = null;
    this.idleTimer = null;
    this.warmingPromise = null;
  }

  snapshot() {
    return {
      state: this.state,
      lastActiveAt: this.lastActiveAt,
      lastHealth: this.lastHealth,
      lastError: this.lastError,
      idleReleaseMs: this.idleReleaseMs,
    };
  }

  async ensureReady() {
    this.lastActiveAt = Date.now();
    this.#resetIdleTimer();
    if (this.state === 'ready') {
      if (this.onHealth) {
        try {
          this.lastHealth = await this.onHealth();
          this.lastError = null;
        } catch (err) {
          this.lastHealth = { ok: false, error: err?.message ?? String(err) };
          this.lastError = this.lastHealth.error;
          this.state = 'released';
        }
      }
      if (this.state === 'ready') return true;
    }

    if (this.warmingPromise) {
      await this.warmingPromise;
      return this.state === 'ready';
    }

    this.state = 'warming';
    this.warmingPromise = (async () => {
      try {
        if (this.onHealth) {
          this.lastHealth = await this.onHealth();
        }
        if (this.onWarm) await this.onWarm();
        this.lastError = null;
        this.state = 'ready';
      } catch (err) {
        this.lastError = err?.message ?? String(err);
        this.lastHealth = { ok: false, error: this.lastError };
        this.state = 'released';
        throw err;
      } finally {
        this.warmingPromise = null;
      }
    })();

    await this.warmingPromise;
    return true;
  }

  touch() {
    this.lastActiveAt = Date.now();
    if (this.state === 'ready') {
      this.#resetIdleTimer();
    }
  }

  async release() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.state === 'cold' || this.state === 'released') return;
    if (this.onRelease) await this.onRelease();
    this.state = 'released';
  }

  #resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleReleaseMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.release();
    }, this.idleReleaseMs);
    this.idleTimer.unref?.();
  }
}
