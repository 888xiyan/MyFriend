/**
 * 第 4 层：动作决策层 — AR(4) 自回归角速度先验（905 参数规格）。
 *
 * 181 通道 × (偏置 + 4 阶滞后) = 905。
 * 通道布局：53 骨角速度 159 维 + 帧辅助通道速度 19 维 + yaw / 根水平速度 3 维。
 * 当局部技能选择器置信度偏低或传感器/状态抖动时提供平滑的角速度先验。
 */

export const AR4_PRIOR_SPEC = Object.freeze({
  order: 4,
  dim: 181,
  expectedParams: 905,
  yawChannel: 178,
});

function emptyChannelWeights() {
  return Array.from({ length: AR4_PRIOR_SPEC.dim }, () => [0, 0, 0, 0, 0]);
}

export class AR4AngularPrior {
  constructor({ coeffs = [0.55, -0.22, 0.12, -0.05], weights = null } = {}) {
    this.coeffs = coeffs;
    this.paramCount = AR4_PRIOR_SPEC.expectedParams;
    this.trained = Boolean(weights);
    this.weights = weights?.weights ?? emptyChannelWeights();
    if (!this.trained) {
      this.weights[AR4_PRIOR_SPEC.yawChannel] = [0, coeffs[0], coeffs[1], coeffs[2], coeffs[3]];
    }
  }

  predictChannel(channel, history = []) {
    const w = this.weights[channel] ?? [0, 0, 0, 0, 0];
    let acc = w[0] ?? 0;
    for (let i = 0; i < 4; i++) acc += (w[i + 1] ?? 0) * (history[i] ?? 0);
    return acc;
  }

  predict(history = []) {
    if (Array.isArray(history[0])) {
      const yawHist = history.map((row) => row?.[AR4_PRIOR_SPEC.yawChannel] ?? 0);
      return Math.max(-0.8, Math.min(0.8, this.predictChannel(AR4_PRIOR_SPEC.yawChannel, yawHist)));
    }
    if (!this.trained) {
      let acc = 0;
      for (let i = 0; i < 4; i++) acc += (this.coeffs[i] ?? 0) * (history[i] ?? 0);
      return Math.max(-0.8, Math.min(0.8, acc));
    }
    return Math.max(-0.8, Math.min(0.8, this.predictChannel(AR4_PRIOR_SPEC.yawChannel, history)));
  }
}
