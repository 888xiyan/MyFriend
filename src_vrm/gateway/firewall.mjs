/**
 * 第 2 层：网关与编排层 — 防火墙（白名单校验 + 数值边界钳位）。
 * 隔开“不稳定的 AI 输出”和“确定性的动作引擎”的保险丝。
 */

import { EXPRESSION_ENUM, GESTURE_ENUM, OPERATION_ENUM } from '../assets/schema.mjs';
import { compileIntentToActionKey } from '../semantic/action_registry.mjs';

const OP_SET = new Set(OPERATION_ENUM);
const EXP_SET = new Set(EXPRESSION_ENUM);
const GESTURE_SET = new Set(GESTURE_ENUM);

function clamp(v, min, max, fallback) {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

/** 校验并清洗 Slot 0 输出 */
export function sanitizeIntentPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'intent payload is not an object', value: null };
  }
  const operation = OP_SET.has(raw.operation) ? raw.operation : 'unsupported';
  const baseRaw = raw.base && typeof raw.base === 'object' ? raw.base : {};
  const base = {
    switchBase: Boolean(baseRaw.switchBase),
    intensity: clamp(baseRaw.intensity, 0, 1, 0.4),
    rest: Boolean(baseRaw.rest),
  };

  const intents = [];
  const rawIntents = Array.isArray(raw.intents) ? raw.intents.slice(0, 4) : [];
  for (const item of rawIntents) {
    const actionKey = compileIntentToActionKey(item);
    if (!actionKey) continue; // 白名单过滤
    intents.push({
      actionKey,
      part: item.part === 'arm' || item.part === 'head' || item.part === 'torso' || item.part === 'body' ? item.part : 'arm',
      side: item.side === 'left' || item.side === 'right' || item.side === 'center' ? item.side : 'right',
      action: String(item.action ?? ''),
      height: item.height === 'low' || item.height === 'mid' || item.height === 'high' ? item.height : 'mid',
      amplitude: clamp(item.amplitude, 0, 1.2, 0.9),
      speed: clamp(item.speed, 0.3, 2.0, 1.0),
      hold: clamp(item.hold, 0, 10, 0),
      delay: clamp(item.delay, 0, 5, 0),
    });
  }

  return {
    ok: true,
    reason: null,
    value: { operation, base, intents },
  };
}

/** 校验并清洗 Slot 1 输出 */
export function sanitizeDialoguePayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      reason: 'dialogue payload is not an object',
      value: { reply: '我在听着呢。', expression: 'neutral', gesture: 'none', engagement: 'short' },
    };
  }
  const reply = String(raw.reply ?? '').trim().slice(0, 160) || '嗯嗯，我在呢。';
  const expression = EXP_SET.has(raw.expression) ? raw.expression : 'neutral';
  const gesture = GESTURE_SET.has(raw.gesture) ? raw.gesture : 'none';
  const engagement = raw.engagement === 'short' ? 'short' : 'continuous';
  return {
    ok: true,
    reason: null,
    value: { reply, expression, gesture, engagement },
  };
}
