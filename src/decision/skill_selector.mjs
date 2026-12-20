/**
 * 第 4 层：动作决策层 — 局部技能与周期选择器（对应 policy/、expert.json、wave.json、timing.json）。
 *
 * 参数量级：3.9k – 15k 参数
 * 输入：意图编码器产出的 24 维定长意图向量（方案一） + 21 个主干关节当前姿态与角速度（126 维）
 * 输出：只在对应动作类内取 argmax，选出最顺手的预录片段 ID 和重复周期数 [1, 2, 3, 4]。
 */

import { encodeIntentVector, INTENT_VECTOR_DIM } from './intent_encoder.mjs';
import { argmax, countMLPParams, createDeterministicMLP, forwardOneLayerMLP, softmax } from './math_net.mjs';

export const SKILL_SELECTOR_SPEC = Object.freeze({
  semanticDim: INTENT_VECTOR_DIM,
  coreDim: 126,
  inDim: INTENT_VECTOR_DIM + 126,
  clipHiddenDim: 48,
  clipOutDim: 16,
  cycleHiddenDim: 26,
  cycleOutDim: 4,
  clipParams: countMLPParams(INTENT_VECTOR_DIM + 126, 48, 16),
  cycleParams: countMLPParams(INTENT_VECTOR_DIM + 126, 26, 4),
  expectedParams: countMLPParams(INTENT_VECTOR_DIM + 126, 48, 16) + countMLPParams(INTENT_VECTOR_DIM + 126, 26, 4),
});

export class SkillSelectorModel {
  constructor({
    semanticDim = SKILL_SELECTOR_SPEC.semanticDim,
    coreDim = SKILL_SELECTOR_SPEC.coreDim,
    hiddenDim = SKILL_SELECTOR_SPEC.clipHiddenDim,
    maxClips = SKILL_SELECTOR_SPEC.clipOutDim,
    seed = 71,
    weights = null,
  } = {}) {
    this.semanticDim = semanticDim;
    this.coreDim = coreDim;
    this.inDim = semanticDim + coreDim;
    this.clipNet = weights?.clipNet ?? createDeterministicMLP(this.inDim, hiddenDim, maxClips, seed, 0.03);
    this.cycleNet = weights?.cycleNet ?? createDeterministicMLP(this.inDim, SKILL_SELECTOR_SPEC.cycleHiddenDim, 4, seed + 1, 0.03);
  }

  encodeInput({
    intent = null,
    expression = 'neutral',
    intentVector = null,
    semanticIndex = null,
    coreFeatures126 = null,
  } = {}) {
    const x = new Float32Array(this.inDim);
    if (intentVector) {
      for (let i = 0; i < Math.min(this.semanticDim, intentVector.length); i++) x[i] = intentVector[i];
    } else if (intent) {
      const encoded = encodeIntentVector({ intent, expression });
      for (let i = 0; i < Math.min(this.semanticDim, encoded.length); i++) x[i] = encoded[i];
    } else if (semanticIndex !== null && semanticIndex !== undefined) {
      x[Math.max(0, Math.min(this.semanticDim - 1, semanticIndex | 0))] = 1;
    }
    if (coreFeatures126) {
      for (let i = 0; i < Math.min(this.coreDim, coreFeatures126.length); i++) {
        x[this.semanticDim + i] = coreFeatures126[i];
      }
    }
    return x;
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
    const x = this.encodeInput({ intent, expression, intentVector, semanticIndex, coreFeatures126 });
    const clipLogits = forwardOneLayerMLP(x, this.clipNet);
    const clipProbs = softmax(clipLogits);
    const cycleLogits = forwardOneLayerMLP(x, this.cycleNet);
    const cycleIdx = argmax(cycleLogits);

    const classIds = fallbackKey
      ? availableClipIds.filter((id) => id === fallbackKey || id.endsWith(String(fallbackKey).split('-').slice(1).join('-')))
      : availableClipIds;
    const candidates = classIds.length > 0 ? classIds : availableClipIds;
    let chosenIdx = 0;
    let best = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const globalIdx = availableClipIds.indexOf(candidates[i]);
      const score = clipProbs[Math.max(0, Math.min(clipProbs.length - 1, globalIdx >= 0 ? globalIdx : i))] ?? 0;
      if (score > best) {
        best = score;
        chosenIdx = i;
      }
    }
    const clipId = candidates[chosenIdx] ?? fallbackKey ?? availableClipIds[0] ?? null;
    return {
      clipId,
      confidence: best === -Infinity ? 0 : best,
      cycles: cycleIdx + 1,
    };
  }
}
