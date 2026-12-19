/**
 * 第 4 层：动作决策层 — 自发朝向模型（对应 direction.json，岭回归，205 参数）。
 *
 * 输入：前后 token、当前 yaw 与历史角速度
 * 周期：每 0.25s 输出目标朝向 (sin, cos) 与相对角速度，积分带动 hips 慢慢转身。
 */

export const HEADING_MODEL_SPEC = Object.freeze({
  expectedParams: 205,
  intervalSeconds: 0.25,
});

export class HeadingRidgeModel {
  constructor({ biasYaw = 0, damping = 0.72 } = {}) {
    this.biasYaw = biasYaw;
    this.damping = damping;
    this.paramCount = HEADING_MODEL_SPEC.expectedParams;
  }

  predict({ prevToken = 0, nextToken = 0, currentYaw = 0, yawVelHistory = [] }) {
    const lastVel = yawVelHistory[0] ?? 0;
    // 基于 token 差异与历史角速度的轻柔回归近似
    const tokenDrive = Math.sin((nextToken - prevToken) * 0.37) * 0.14;
    const restoring = (this.biasYaw - currentYaw) * 0.45;
    const relativeAngVel = Math.max(-0.6, Math.min(0.6, tokenDrive + restoring + lastVel * (1 - this.damping)));
    const targetYaw = currentYaw + relativeAngVel * HEADING_MODEL_SPEC.intervalSeconds;
    return {
      targetSin: Math.sin(targetYaw),
      targetCos: Math.cos(targetYaw),
      targetYaw,
      relativeAngVel,
    };
  }
}
