/**
 * 第 2 层：网关与编排层 — llama-server 进程生命周期（预热 / 保活 / 空闲释放）。
 */

export class LLMProcessLifecycle {
  constructor({ idleReleaseMs = 5 * 60 * 1000, onWarm = null, onRelease = null } = {}) {
    this.idleReleaseMs = idleReleaseMs;
    this.onWarm = onWarm;
    this.onRelease = onRelease;
    this.state = 'cold'; // cold | warming | ready | released
    this.lastActiveAt = 0;
    this.idleTimer = null;
  }

  async ensureReady() {
    this.lastActiveAt = Date.now();
    this.#resetIdleTimer();
    if (this.state === 'ready') return true;
    this.state = 'warming';
    if (this.onWarm) await this.onWarm();
    this.state = 'ready';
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
