/**
 * 第 1 层：交互与呈现层 — 10Hz / 15s 滑窗遥测看板缓冲。
 */

export class TelemetryWindow {
  constructor({ sampleHz = 10, windowSeconds = 15 } = {}) {
    this.sampleHz = sampleHz;
    this.windowSeconds = windowSeconds;
    this.maxSamples = Math.max(10, Math.round(sampleHz * windowSeconds)); // 默认 150 点
    this.minIntervalMs = Math.round(1000 / sampleHz);
    this.lastSampleAt = 0;
    this.samples = [];
  }

  /** 按 10Hz 节流写入一帧遥测指标 */
  record(telemetry, nowMs = Date.now(), { force = false } = {}) {
    if (!force && nowMs - this.lastSampleAt < this.minIntervalMs) return false;
    this.lastSampleAt = nowMs;
    this.samples.push({
      t: nowMs,
      baseState: telemetry.baseState,
      codeId: telemetry.codeId,
      yaw: Number((telemetry.yaw ?? 0).toFixed(4)),
      residual: Number((telemetry.residual ?? 0).toFixed(5)),
      solverRounds: telemetry.solverRounds ?? 0,
      recoveryRounds: telemetry.recoveryRounds ?? 0,
      grounded: Boolean(telemetry.grounded),
      fallbackUsed: Boolean(telemetry.fallbackUsed),
      activeAction: telemetry.activeAction ?? null,
    });
    if (this.samples.length > this.maxSamples) {
      this.samples.splice(0, this.samples.length - this.maxSamples);
    }
    return true;
  }

  snapshot() {
    const n = this.samples.length;
    const latest = n > 0 ? this.samples[n - 1] : null;
    let avgResidual = 0;
    let fallbackCount = 0;
    for (const s of this.samples) {
      avgResidual += s.residual;
      if (s.fallbackUsed) fallbackCount += 1;
    }
    return {
      sampleHz: this.sampleHz,
      windowSeconds: this.windowSeconds,
      count: n,
      avgResidual: n > 0 ? Number((avgResidual / n).toFixed(5)) : 0,
      fallbackCount,
      latest,
      samples: this.samples,
    };
  }
}
