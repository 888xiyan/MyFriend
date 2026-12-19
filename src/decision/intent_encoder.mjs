/**
 * 第 4 层：动作决策层 — 意图编码器（方案一：确定性拼装，零训练，24 维定长向量）。
 *
 * 将 Slot 0/1 经防火墙清洗后的异构 JSON（离散字段、13 种情绪枚举、连续数值与缺失标记）
 * 确定性地编码为 24 维浮点向量，供下游 SkillSelector 等微型决策模型消费。
 *
 * 槽位布局（共 24 维）：
 * - [0..3]   part one-hot: [arm, head, torso, body]
 * - [4..6]   side one-hot: [left, right, center]
 * - [7..10]  action one-hot: ALLOWED_ACTION_KEYS 白名单前 4 槽
 * - [11..13] height one-hot: [low, mid, high]
 * - [14..15] expression 2D VA 坐标: [valence, arousal] ∈ [-1, 1]
 * - [16..19] 连续数值线性归一化到 [0, 1]: [amplitude, speed, hold, delay]
 * - [20..23] 存在标志位 mask: [has_amplitude, has_speed, has_hold, has_delay]
 */

import { ALLOWED_ACTION_KEYS } from '../semantic/action_registry.mjs';

export const INTENT_VECTOR_DIM = 24;

export const PART_ORDER = Object.freeze(['arm', 'head', 'torso', 'body']);
export const SIDE_ORDER = Object.freeze(['left', 'right', 'center']);
export const HEIGHT_ORDER = Object.freeze(['low', 'mid', 'high']);

/** 13 种情绪到 Valence-Arousal (VA) 二维连续空间的映射表（[-1, 1]） */
export const EXPRESSION_VA_MAP = Object.freeze({
  neutral:   [0.0,  0.0],
  happy:     [0.8,  0.4],
  excited:   [0.9,  0.9],
  gentle:    [0.6, -0.2],
  shy:       [0.35, 0.25],
  surprised: [0.15, 0.85],
  confused:  [-0.2, 0.2],
  thinking:  [0.05, -0.1],
  sad:       [-0.8, -0.4],
  worried:   [-0.55, 0.45],
  annoyed:   [-0.6, 0.6],
  sleepy:    [0.1, -0.9],
  proud:     [0.7,  0.5],
});

/** 默认值表（用于缺失字段填充，同时配合存在标志位区分“未传”与“显式零值”） */
const DEFAULT_NUMERICS = Object.freeze({
  amplitude: 0.9,
  speed: 1.0,
  hold: 0.0,
  delay: 0.0,
});

function clamp01(x) {
  return Math.max(0, Math.min(1, x));
}

function normalizeLinear(v, min, max) {
  return clamp01((v - min) / (max - min));
}

/** 情绪名转二维 VA 坐标 */
export function expressionToVA(expression) {
  return EXPRESSION_VA_MAP[expression] ?? EXPRESSION_VA_MAP.neutral;
}

/**
 * 将结构化意图 + 情绪编码为 24 维定长 Float32Array。
 * @param {object} params
 * @param {object} [params.intent] - 防火墙清洗后的单条 intent（含 part/side/actionKey/action/height/amplitude/speed/hold/delay）
 * @param {string} [params.expression='neutral'] - 13 种情绪枚举之一
 * @returns {Float32Array} 长度 24
 */
export function encodeIntentVector({ intent = null, expression = 'neutral' } = {}) {
  const vec = new Float32Array(INTENT_VECTOR_DIM);

  // [14..15] 情绪 VA 坐标（即使没有局部 intent 也写入当前情绪）
  const [valence, arousal] = expressionToVA(expression);
  vec[14] = valence;
  vec[15] = arousal;

  if (!intent || typeof intent !== 'object') {
    // 缺失 intent 时填默认归一化值，存在标志位 [20..23] 全 0
    vec[16] = normalizeLinear(DEFAULT_NUMERICS.amplitude, 0, 1.2);
    vec[17] = normalizeLinear(DEFAULT_NUMERICS.speed, 0.3, 2.0);
    vec[18] = normalizeLinear(DEFAULT_NUMERICS.hold, 0, 10.0);
    vec[19] = normalizeLinear(DEFAULT_NUMERICS.delay, 0, 5.0);
    return vec;
  }

  // [0..3] part one-hot
  const partIdx = PART_ORDER.indexOf(intent.part);
  if (partIdx >= 0) vec[partIdx] = 1;

  // [4..6] side one-hot
  const sideIdx = SIDE_ORDER.indexOf(intent.side);
  if (sideIdx >= 0) vec[4 + sideIdx] = 1;

  // [7..10] action one-hot（按 actionKey 或 side-action 匹配白名单前 4 槽）
  const actionKey =
    intent.actionKey ??
    (intent.side && intent.action ? `${intent.side}-${intent.action}` : null);
  const actionIdx = actionKey ? ALLOWED_ACTION_KEYS.indexOf(actionKey) : -1;
  if (actionIdx >= 0 && actionIdx < 4) vec[7 + actionIdx] = 1;

  // [11..13] height one-hot
  const heightIdx = HEIGHT_ORDER.indexOf(intent.height);
  if (heightIdx >= 0) vec[11 + heightIdx] = 1;

  // [16..19] 数值归一化 + [20..23] 存在标志位
  const fields = [
    { key: 'amplitude', min: 0, max: 1.2, valIdx: 16, maskIdx: 20 },
    { key: 'speed', min: 0.3, max: 2.0, valIdx: 17, maskIdx: 21 },
    { key: 'hold', min: 0, max: 10.0, valIdx: 18, maskIdx: 22 },
    { key: 'delay', min: 0, max: 5.0, valIdx: 19, maskIdx: 23 },
  ];

  for (const f of fields) {
    const raw = intent[f.key];
    const hasField = Number.isFinite(raw);
    const val = hasField ? raw : DEFAULT_NUMERICS[f.key];
    vec[f.valIdx] = normalizeLinear(val, f.min, f.max);
    vec[f.maskIdx] = hasField ? 1 : 0;
  }

  return vec;
}
