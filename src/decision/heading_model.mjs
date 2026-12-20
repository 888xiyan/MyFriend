/**
 * 第 4 层：动作决策层 — 自发朝向模型（对应 direction.json，岭回归，205 参数）。
 *
 * 特征 100 维：prev token one-hot(48) + cur token one-hot(48) + sin(yaw) + cos(yaw) + omega/0.1 + bias
 * 输出：目标朝向 (sin, cos) 共 200 参数，相对角速度 5 参数，合计 205。
 * 周期：每 0.25s 输出目标朝向与相对角速度，积分带动 hips 慢慢转身。
 */

import { BASE_CODE_COUNT } from '../assets/schema.mjs';
import { ridgePredict } from './math_net.mjs';

export const HEADING_MODEL_SPEC = Object.freeze({
  expectedParams: 205,
  featureDim: 100,
  intervalSeconds: 0.25,
});

export function encodeHeadingFeatures({ prevToken = 0, nextToken = 0, currentYaw = 0, yawVel = 0 } = {}) {
  const x = new Array(HEADING_MODEL_SPEC.featureDim).fill(0);
  const p = Math.max(0, Math.min(BASE_CODE_COUNT - 1, prevToken | 0));
  const c = Math.max(0, Math.min(BASE_CODE_COUNT - 1, nextToken | 0));
  x[p] = 1;
  x[BASE_CODE_COUNT + c] = 1;
  x[96] = Math.sin(currentYaw);
  x[97] = Math.cos(currentYaw);
  x[98] = yawVel / 0.1;
  x[99] = 1;
  return x;
}

export function encodeHeadingVelocityFeatures({ prevToken = 0, nextToken = 0, currentYaw = 0, yawVel = 0 } = {}) {
  return [
    1,
    Math.sin(currentYaw),
    Math.cos(currentYaw),
    yawVel,
    ((nextToken | 0) - (prevToken | 0)) / BASE_CODE_COUNT,
  ];
}

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export class HeadingRidgeModel {
  constructor({ biasYaw = 0, damping = 0.72, weights = null } = {}) {
    this.biasYaw = biasYaw;
    this.damping = damping;
    this.paramCount = HEADING_MODEL_SPEC.expectedParams;
    this.trained = Boolean(weights);
    this.goalWeights = weights?.goalWeights ?? [
      Array(HEADING_MODEL_SPEC.featureDim).fill(0),
      Array(HEADING_MODEL_SPEC.featureDim).fill(0),
    ];
    this.velocityWeights = weights?.velocityWeights ?? [0, 0, 0, 0.28, 0.12];
  }

  predict({ prevToken = 0, nextToken = 0, currentYaw = 0, yawVelHistory = [] }) {
    const lastVel = yawVelHistory[0] ?? 0;
    if (!this.trained) {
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

    const feat = encodeHeadingFeatures({ prevToken, nextToken, currentYaw, yawVel: lastVel });
    const [rawSin, rawCos] = ridgePredict(this.goalWeights, feat);
    const norm = Math.hypot(rawSin, rawCos) || 1;
    const targetSin = rawSin / norm;
    const targetCos = rawCos / norm;
    const targetYaw = Math.atan2(targetSin, targetCos);
    const velFeat = encodeHeadingVelocityFeatures({ prevToken, nextToken, currentYaw, yawVel: lastVel });
    let relativeAngVel = 0;
    for (let i = 0; i < 5; i++) relativeAngVel += (this.velocityWeights[i] ?? 0) * velFeat[i];
    const headingErr = wrapAngle(targetYaw - currentYaw) / HEADING_MODEL_SPEC.intervalSeconds;
    relativeAngVel = Math.max(-0.6, Math.min(0.6, 0.65 * relativeAngVel + 0.35 * headingErr));
    return { targetSin, targetCos, targetYaw, relativeAngVel };
  }
}
