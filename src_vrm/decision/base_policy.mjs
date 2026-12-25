/**
 * 第 4 层：动作决策层 — 底座行为策略（对应 models/control/base.json，1 层 MLP，1,103 参数）。
 *
 * 输入：上次状态 one-hot（15 维）+ 是否休息 + 是否说话 + 活动强度（共 18 维，不吃姿态）
 * 输出：15 个状态的概率：0=chat 连续底座 / 1..13=13 段待机 / 14=activity
 */

import { createDeterministicMLP, forwardOneLayerMLP, mulberry32, sampleCategorical, softmax } from './math_net.mjs';

export const BASE_POLICY_SPEC = Object.freeze({
  inDim: 18,
  hiddenDim: 32, // 18*32 + 32 + 32*15 + 15 = 1,103 参数
  outDim: 15,
  expectedParams: 1103,
});

export class BasePolicyModel {
  constructor({ weights = null, seed = 29 } = {}) {
    this.weights =
      weights ??
      createDeterministicMLP(
        BASE_POLICY_SPEC.inDim,
        BASE_POLICY_SPEC.hiddenDim,
        BASE_POLICY_SPEC.outDim,
        seed,
        0.05,
      );
    this.rng = mulberry32(seed);
  }

  encodeInput({ lastState = 0, isResting = false, isSpeaking = false, activityIntensity = 0.3 }) {
    const x = new Float32Array(BASE_POLICY_SPEC.inDim);
    const s = Math.max(0, Math.min(14, lastState | 0));
    x[s] = 1;
    x[15] = isResting ? 1 : 0;
    x[16] = isSpeaking ? 1 : 0;
    x[17] = Math.max(0, Math.min(1, activityIntensity));
    return x;
  }

  step(context) {
    const x = this.encodeInput(context);
    const logits = forwardOneLayerMLP(x, this.weights);

    // 显式语义先验：说话时偏向 chat 底座(0)，休息时偏向待机(1..13)，高强度偏向 activity(14)
    if (context.isSpeaking) logits[0] += 1.6;
    if (context.isResting) {
      for (let i = 1; i <= 13; i++) logits[i] += 0.9;
    }
    if ((context.activityIntensity ?? 0) > 0.7) logits[14] += 1.1;

    const probs = softmax(logits);
    const stateId = sampleCategorical(probs, this.rng);
    return {
      stateId,
      stateType: stateId === 0 ? 'chat' : stateId === 14 ? 'activity' : 'idle',
      probs,
    };
  }
}
