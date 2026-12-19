/**
 * 第 4 层：动作决策层 — 底座原型转移模型（对应 models/body/，1 层 MLP，28,080 参数）。
 *
 * 输入：过去 2 个原型 token 的 one-hot（48 + 48 + 1 偏置标记 = 97 维）
 * 输出：48 个动作原型的概率，乘上接缝角距惩罚和防重复系数后随机抽取下一个 token。
 */

import { BASE_CODE_COUNT } from '../assets/schema.mjs';
import { createDeterministicMLP, forwardOneLayerMLP, mulberry32, sampleCategorical, softmax } from './math_net.mjs';

export const BODY_TRANSITION_SPEC = Object.freeze({
  inDim: 97,
  hiddenDim: 192, // 97*192 + 192 + 192*48 + 48 = 28,080 参数
  outDim: BASE_CODE_COUNT,
  expectedParams: 28080,
});

export class BodyTransitionModel {
  constructor({ weights = null, seed = 13, repeatPenalty = 0.35 } = {}) {
    this.weights =
      weights ??
      createDeterministicMLP(
        BODY_TRANSITION_SPEC.inDim,
        BODY_TRANSITION_SPEC.hiddenDim,
        BODY_TRANSITION_SPEC.outDim,
        seed,
        0.04,
      );
    this.rng = mulberry32(seed);
    this.repeatPenalty = repeatPenalty;
    this.seamDistances = new Float32Array(BASE_CODE_COUNT);
  }

  /** 可选注入当前帧到各原型起点的接缝角距表 */
  setSeamDistances(distances) {
    for (let i = 0; i < BASE_CODE_COUNT; i++) {
      this.seamDistances[i] = distances[i] ?? 0;
    }
  }

  /** 编码过去 2 个原型 token 为 97 维 one-hot 向量 */
  encodeInput(prevToken, curToken) {
    const x = new Float32Array(BODY_TRANSITION_SPEC.inDim);
    const p = Math.max(0, Math.min(BASE_CODE_COUNT - 1, prevToken | 0));
    const c = Math.max(0, Math.min(BASE_CODE_COUNT - 1, curToken | 0));
    x[p] = 1;
    x[BASE_CODE_COUNT + c] = 1;
    x[96] = 1; // 有效性 / 偏置槽位
    return x;
  }

  /** 采样下一个底座原型 token ∈ [0, 47] */
  sampleNext(prevToken, curToken) {
    const x = this.encodeInput(prevToken, curToken);
    const logits = forwardOneLayerMLP(x, this.weights);
    const baseProbs = softmax(logits);

    // 乘上接缝角距惩罚 exp(-dist) 和防重复系数
    const adjusted = new Float32Array(BASE_CODE_COUNT);
    let sum = 0;
    for (let i = 0; i < BASE_CODE_COUNT; i++) {
      const seamFactor = Math.exp(-this.seamDistances[i] * 0.8);
      const repFactor = i === curToken ? this.repeatPenalty : i === prevToken ? 0.65 : 1.0;
      const v = baseProbs[i] * seamFactor * repFactor;
      adjusted[i] = v;
      sum += v;
    }
    if (sum > 0) {
      for (let i = 0; i < BASE_CODE_COUNT; i++) adjusted[i] /= sum;
    }
    return sampleCategorical(adjusted, this.rng);
  }
}
