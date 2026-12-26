/**
 * OpenAI 兼容慢思考客户端（用于对接 SGLang / vLLM / 云端 OpenAI-compat 接口）。
 * 纯 Node fetch 实现，零第三方依赖。
 */

import { EXPRESSION_ENUM } from '../assets/schema.mjs';

export const ALLOWED_ACTOR_ACTIONS = Object.freeze([
  'wave_right',
  'wave_left',
  'raise_both',
  'idle',
  'balloon_catch',
]);
const ACTION_SET = new Set(ALLOWED_ACTOR_ACTIONS);
const EXP_SET = new Set(EXPRESSION_ENUM);
const TAG_EXP_RE = /\[exp:([a-zA-Z0-9_-]+)\]/i;
const TAG_GESTURE_RE = /\[g:([a-zA-Z0-9_-]+)\]/i;
const TAG_ACTION_RE = /\[act:([a-zA-Z0-9_-]+)\]/i;

function normalizeBaseUrl(url) {
  const clean = String(url ?? 'http://127.0.0.1:30000/v1').trim().replace(/\/+$/, '');
  return clean.endsWith('/v1') ? clean : `${clean}/v1`;
}

/** 剥离 <think>...</think> 思考块与控制标签，提取纯回复文本、表情与手势 */
export function parseSGLangReply(rawText) {
  let text = String(rawText ?? '');
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  let expression = 'neutral';
  const expMatch = TAG_EXP_RE.exec(text);
  if (expMatch) {
    const candidate = expMatch[1].toLowerCase();
    if (EXP_SET.has(candidate)) expression = candidate;
  }

  let gesture = 'none';
  const gMatch = TAG_GESTURE_RE.exec(text);
  if (gMatch) {
    const g = gMatch[1].toLowerCase();
    if (g === 'left_wave' || g === 'right_wave') gesture = g;
  }

  let action = null;
  const actMatch = TAG_ACTION_RE.exec(text);
  if (actMatch) {
    const candidate = actMatch[1].toLowerCase();
    if (ACTION_SET.has(candidate)) action = candidate;
  }
  if (!action && gesture === 'left_wave') action = 'wave_left';
  if (!action && gesture === 'right_wave') action = 'wave_right';

  const cleanReply = text
    .replace(/\[exp:[a-zA-Z0-9_-]+\]/gi, '')
    .replace(/\[g:[a-zA-Z0-9_-]+\]/gi, '')
    .replace(/\[act:[a-zA-Z0-9_-]+\]/gi, '')
    .trim();

  return {
    reply: cleanReply || '嗯嗯，我在听着呢。',
    expression,
    gesture,
    action,
  };
}

/** 探测 OpenAI-compat / SGLang 健康状态并返回可用模型列表 */
export async function probeSGLangHealth({ baseUrl, apiKey = null, timeoutMs = 3000 } = {}) {
  const root = normalizeBaseUrl(baseUrl);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const resp = await fetch(`${root}/models`, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  const models = Array.isArray(data?.data) ? data.data.map((m) => m.id).filter(Boolean) : [];
  return { ok: true, baseUrl: root, models };
}

/** 调用 SGLang /v1/chat/completions 完成一次对话 */
export async function callSGLangChat({
  baseUrl,
  model = 'Qwen3.5-2B-FP8',
  apiKey = null,
  systemPrompt = '',
  messages = [],
  userText = '',
  maxTokens = 160,
  temperature = 0.5,
  frequencyPenalty = 0.4,
  timeoutMs = 15000,
  signal = null,
} = {}) {
  const root = normalizeBaseUrl(baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const fullMessages = [];
  if (systemPrompt && systemPrompt.trim()) {
    fullMessages.push({ role: 'system', content: systemPrompt.trim() });
  }
  for (const m of messages) {
    if (m?.role && m?.content) fullMessages.push({ role: m.role, content: String(m.content) });
  }
  if (userText && String(userText).trim()) {
    fullMessages.push({ role: 'user', content: String(userText).trim() });
  }

  const reqSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const startedAt = Date.now();
  const resp = await fetch(`${root}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages: fullMessages,
      max_tokens: maxTokens,
      temperature,
      frequency_penalty: frequencyPenalty,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: reqSignal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`SGLang HTTP ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content ?? '';
  const parsed = parseSGLangReply(content);
  return {
    ...parsed,
    raw: content,
    model: data?.model ?? model,
    latencyMs: Date.now() - startedAt,
    usage: data?.usage ?? null,
  };
}
