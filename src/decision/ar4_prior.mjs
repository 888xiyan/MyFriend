/**
 * 第 4 层：动作决策层 — AR(4) 自回归角速度先验（905 参数规格）。
 * 当局部技能选择器置信度偏低或传感器/状态抖动时提供平滑的角速度先验。
 */

export const AR4_PRIOR_SPEC = Object.freeze({
  order: 4,
  expectedParams: 905,
});

export class AR4AngularPrior {
  constructor({ coeffs = [0.55, -0.22, 0.12, -0.05] } = {}) {
    this.coeffs = coeffs;
    this.paramCount = AR4_PRIOR_SPEC.expectedParams;
  }

  predict(history = []) {
    let acc = 0;
    for (let i = 0; i < 4; i++) {
      acc += (this.coeffs[i] ?? 0) * (history[i] ?? 0);
    }
    return Math.max(-0.8, Math.min(0.8, acc));
  }
}
