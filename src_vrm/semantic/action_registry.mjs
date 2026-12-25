/**
 * 第 3 层：语义与对话层 — 规则映射表（结构化意图 → 标准动作键白名单）。
 * 例如：{ side: "left", action: "向上举过头部" } -> "left-向上举过头部"
 */

export const ALLOWED_ACTION_KEYS = Object.freeze([
  'left-向上举过头部',
  'right-向上举过头部',
  'left-挥手',
  'right-挥手',
]);

const ALLOWED_SET = new Set(ALLOWED_ACTION_KEYS);

const ACTION_ALIAS_MAP = new Map([
  ['向上举过头部', '向上举过头部'],
  ['举过头顶', '向上举过头部'],
  ['举手', '向上举过头部'],
  ['举高', '向上举过头部'],
  ['挥手', '挥手'],
  ['招手', '挥手'],
  ['打招呼', '挥手'],
]);

/** 将单条 intent 编译为标准动作键；不在白名单中则返回 null */
export function compileIntentToActionKey(intent) {
  if (!intent || typeof intent !== 'object') return null;
  const side = intent.side === 'left' || intent.side === 'right' ? intent.side : 'right';
  const normalized = ACTION_ALIAS_MAP.get(intent.action) ?? intent.action;
  const key = `${side}-${normalized}`;
  return ALLOWED_SET.has(key) ? key : null;
}
