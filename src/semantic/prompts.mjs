/**
 * 第 3 层：语义与对话层 — 双槽位提示词与历史裁剪。
 *
 * - Slot 0（动作意图规划，每条消息必经）：系统提示 + 部位扩写规则 + 25+ 组中文 few-shot 模板 + 最近 4 条对话（≤1200 字）
 * - Slot 1（对话与表情，仅 chat 或主动搭话触发）：独立角色人设提示 + 9 组示例 + 同一对话历史
 *
 * 严格约束：提示词与输出完全不接触任何四元数或轨迹帧。
 */

export const PART_EXPANSION_RULES = `
部位扩写规则：
- "手/手臂/胳膊" 未指定左右时，根据上下文优先 right，明确说"左手/左臂"取 left，"右手/右臂"取 right，"双手/两只手"拆分为 left + right 两条 intent。
- "举高/举过头顶/举过头部" 归一化 action="向上举过头部", height="high"。
- "挥手/打招呼/拜拜" 归一化 action="挥手", height="mid"。
- "停下/放下/放松/恢复" 归为 operation="release"。
- 纯闲聊、提问、打招呼且无明确肢体指令时归为 operation="chat"。
`.trim();

export const SLOT0_SYSTEM_PROMPT = `
你是虚拟角色的动作意图规划器。你只输出符合 JSON Schema 的 JSON，绝不输出任何四元数、角度或轨迹帧。
${PART_EXPANSION_RULES}
字段要求：
- operation: "command" | "release" | "chat" | "unsupported"
- base: { switchBase: boolean, intensity: 0..1, rest: boolean }
- intents: 最多 4 条，每条包含 part/side/action/height/amplitude/speed/hold/delay
`.trim();

/** 25 组中文 few-shot 意图示例（供 Slot 0 KV Cache 预热与复用） */
export const SLOT0_FEW_SHOT = Object.freeze([
  { u: '把左手举过头顶', a: { operation: 'command', base: { switchBase: false, intensity: 0.5, rest: false }, intents: [{ part: 'arm', side: 'left', action: '向上举过头部', height: 'high', amplitude: 1, speed: 1, hold: 1.5, delay: 0 }] } },
  { u: '右手挥两下', a: { operation: 'command', base: { switchBase: false, intensity: 0.6, rest: false }, intents: [{ part: 'arm', side: 'right', action: '挥手', height: 'mid', amplitude: 0.9, speed: 1.1, hold: 0, delay: 0 }] } },
  { u: '举起右手', a: { operation: 'command', base: { switchBase: false, intensity: 0.5, rest: false }, intents: [{ part: 'arm', side: 'right', action: '向上举过头部', height: 'high', amplitude: 0.9, speed: 1, hold: 1, delay: 0 }] } },
  { u: '左手挥挥', a: { operation: 'command', base: { switchBase: false, intensity: 0.5, rest: false }, intents: [{ part: 'arm', side: 'left', action: '挥手', height: 'mid', amplitude: 0.8, speed: 1, hold: 0, delay: 0 }] } },
  { u: '双手举高', a: { operation: 'command', base: { switchBase: false, intensity: 0.7, rest: false }, intents: [{ part: 'arm', side: 'left', action: '向上举过头部', height: 'high', amplitude: 1, speed: 1, hold: 1.2, delay: 0 }, { part: 'arm', side: 'right', action: '向上举过头部', height: 'high', amplitude: 1, speed: 1, hold: 1.2, delay: 0 }] } },
  { u: '双手挥手打招呼', a: { operation: 'command', base: { switchBase: false, intensity: 0.75, rest: false }, intents: [{ part: 'arm', side: 'left', action: '挥手', height: 'mid', amplitude: 0.9, speed: 1, hold: 0, delay: 0 }, { part: 'arm', side: 'right', action: '挥手', height: 'mid', amplitude: 0.9, speed: 1, hold: 0, delay: 0.1 }] } },
  { u: '慢慢把左手举高一点', a: { operation: 'command', base: { switchBase: false, intensity: 0.4, rest: false }, intents: [{ part: 'arm', side: 'left', action: '向上举过头部', height: 'high', amplitude: 0.85, speed: 0.6, hold: 2, delay: 0 }] } },
  { u: '快速挥右手', a: { operation: 'command', base: { switchBase: false, intensity: 0.85, rest: false }, intents: [{ part: 'arm', side: 'right', action: '挥手', height: 'mid', amplitude: 1, speed: 1.6, hold: 0, delay: 0 }] } },
  { u: '轻一点举右手', a: { operation: 'command', base: { switchBase: false, intensity: 0.3, rest: false }, intents: [{ part: 'arm', side: 'right', action: '向上举过头部', height: 'mid', amplitude: 0.5, speed: 0.8, hold: 1, delay: 0 }] } },
  { u: '把手放下', a: { operation: 'release', base: { switchBase: false, intensity: 0.25, rest: false }, intents: [] } },
  { u: '放松休息一下', a: { operation: 'release', base: { switchBase: true, intensity: 0.15, rest: true }, intents: [] } },
  { u: '回到待机姿势', a: { operation: 'release', base: { switchBase: true, intensity: 0.2, rest: true }, intents: [] } },
  { u: '停下别动了', a: { operation: 'release', base: { switchBase: false, intensity: 0.1, rest: true }, intents: [] } },
  { u: '取消刚才的动作', a: { operation: 'release', base: { switchBase: false, intensity: 0.2, rest: false }, intents: [] } },
  { u: '今天天气真不错', a: { operation: 'chat', base: { switchBase: false, intensity: 0.4, rest: false }, intents: [] } },
  { u: '你好呀', a: { operation: 'chat', base: { switchBase: false, intensity: 0.5, rest: false }, intents: [] } },
  { u: '你现在开心吗', a: { operation: 'chat', base: { switchBase: false, intensity: 0.45, rest: false }, intents: [] } },
  { u: '给我讲个笑话', a: { operation: 'chat', base: { switchBase: false, intensity: 0.5, rest: false }, intents: [] } },
  { u: '晚安啦', a: { operation: 'chat', base: { switchBase: true, intensity: 0.15, rest: true }, intents: [] } },
  { u: '我有点累了', a: { operation: 'chat', base: { switchBase: false, intensity: 0.3, rest: false }, intents: [] } },
  { u: '你叫什么名字', a: { operation: 'chat', base: { switchBase: false, intensity: 0.4, rest: false }, intents: [] } },
  { u: '谢谢你陪我', a: { operation: 'chat', base: { switchBase: false, intensity: 0.45, rest: false }, intents: [] } },
  { u: '原地后空翻三周', a: { operation: 'unsupported', base: { switchBase: false, intensity: 0.3, rest: false }, intents: [] } },
  { u: '飞到天花板上去', a: { operation: 'unsupported', base: { switchBase: false, intensity: 0.3, rest: false }, intents: [] } },
  { u: '把桌子掀翻', a: { operation: 'unsupported', base: { switchBase: false, intensity: 0.3, rest: false }, intents: [] } },
]);

export const SLOT1_SYSTEM_PROMPT = `
你是一个温柔、自然、有分寸的中文虚拟伙伴。
只输出严格 JSON：{ reply, expression, gesture, engagement }。
- reply: 简短自然的中文回复（不超过 60 字）
- expression: 13 种情绪枚举之一
- gesture: "none" | "left_wave" | "right_wave"
- engagement: "short" | "continuous"
`.trim();

/** 9 组中文对话与表情示例（供 Slot 1 KV Cache 预热） */
export const SLOT1_FEW_SHOT = Object.freeze([
  { u: '你好呀', a: { reply: '你好呀，很高兴见到你！', expression: 'happy', gesture: 'right_wave', engagement: 'continuous' } },
  { u: '今天好累', a: { reply: '辛苦啦，要不要先歇一会儿？', expression: 'gentle', gesture: 'none', engagement: 'continuous' } },
  { u: '我考过啦！', a: { reply: '太棒了，真替你高兴！', expression: 'excited', gesture: 'left_wave', engagement: 'continuous' } },
  { u: '晚安', a: { reply: '晚安，祝你做个好梦。', expression: 'sleepy', gesture: 'none', engagement: 'short' } },
  { u: '你真厉害', a: { reply: '嘿嘿，被你夸得有点不好意思。', expression: 'shy', gesture: 'none', engagement: 'short' } },
  { u: '吓我一跳', a: { reply: '哎呀，没事吧？', expression: 'surprised', gesture: 'none', engagement: 'continuous' } },
  { u: '这个怎么弄', a: { reply: '嗯……让我也仔细想想看。', expression: 'thinking', gesture: 'none', engagement: 'continuous' } },
  { u: '有点难过', a: { reply: '我在这儿陪着你呢。', expression: 'sad', gesture: 'none', engagement: 'continuous' } },
  { u: '哼，不理你了', a: { reply: '别生气嘛，我陪你说说话。', expression: 'worried', gesture: 'none', engagement: 'continuous' } },
]);

/** 裁剪最近 4 条对话，且总字符数不超过 1200 字 */
export function trimDialogueHistory(history = [], maxTurns = 4, maxChars = 1200) {
  const recent = history.slice(-maxTurns);
  const out = [];
  let chars = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const item = recent[i];
    const len = (item.content ?? '').length;
    if (chars + len > maxChars && out.length > 0) break;
    out.unshift(item);
    chars += len;
  }
  return out;
}
