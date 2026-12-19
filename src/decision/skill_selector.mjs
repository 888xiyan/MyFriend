/**
 * 第 4 层：动作决策层 — 局部技能与周期选择器（对应 policy/、expert.json、wave.json、timing.json）。
 *
 * 参数量级：3.9k – 15k 参数
 * 输入：意图编码器产出的 24 维定长意图向量（方案一） + 21 个主干关节当前姿态与角速度（126 维）
 * 输出：只在对应动作类内取 argmax，选出最顺手的预录片段 ID 和重复周期数 [1, 2, 3, 4]。
 */

import { encodeIntentVector, INTENT_VECTOR_DIM } from './intent_encoder.mjs';
import { argmax, createDeterministicMLP, forwardOneLayerMLP, softmax } from './math_net.mjs';

export class SkillSelectorModel {
  constructor({ semanticDim = INTENT_VECTOR_DIM, coreDim = 126, hiddenDim = 48, maxClips = 16, seed = 71 } = {}) {
    this.semanticDim = semanticDim;
    this.coreDim = coreDim;
    this.inDim = semanticDim + coreDim;
    this.clipNet = createDeterministicMLP(this.inDim, hiddenDim, maxClips, seed, 0.03);
    this.cycleNet = createDeterministicMLP(this.inDim, 24, 4, seed + 1, 0.03);
  }

  select({
    intent = null,
    expression = 'neutral',
    intentVector = null,
    semanticIndex = null,
    coreFeatures126,
    fallbackKey = null,
    availableClipIds = [],
  }) {
    const x = new Float32Array(this.inDim);

    // 优先使用传入的定长意图向量，否则调用方案一确定性意图编码器
    if (intentVector) {
      for (let i = 0; i < Math.min(this.semanticDim, intentVector.length); i++) {
        x[i] = intentVector[i];
      }
    } else if (intent) {
      const encoded = encodeIntentVector({ intent, expression });
      for (let i = 0; i < Math.min(this.semanticDim, encoded.length); i++) {
        x[i] = encoded[i];
      }
    } else if (semanticIndex !== null && semanticIndex !== undefined) {
      // 兼容旧的整数 one-hot 传入方式
      x[Math.max(0, Math.min(this.semanticDim - 1, semanticIndex | 0))] = 1;
    }

    if (coreFeatures126) {
      for (let i = 0; i < Math.min(this.coreDim, coreFeatures126.length); i++) {
        x[this.semanticDim + i] = coreFeatures126[i];
      }
    }

    const clipLogits = forwardOneLayerMLP(x, this.clipNet);
    const clipProbs = softmax(clipLogits);
    const cycleLogits = forwardOneLayerMLP(x, this.cycleNet);
    const cycleIdx = argmax(cycleLogits); // 0..3 -> 周期 1..4

    const candidateCount = availableClipIds.length;
    const chosenIdx = candidateCount > 0 ? argmax(clipProbs.subarray(0, candidateCount)) : 0;
    const clipId = fallbackKey ?? availableClipIds[chosenIdx] ?? null;

    return {
      clipId,
      confidence: clipProbs[chosenIdx] ?? 0,
      cycles: cycleIdx + 1, // [1, 2, 3, 4]
    };
  }
}
