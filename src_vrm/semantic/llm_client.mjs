/**
 * 第 3 层：语义与对话层 — 本地 llama-server (--parallel 2) 双 KV Cache 槽位客户端。
 *
 * 槽位隔离：
 * - Slot 0：动作意图规划（每条消息必经），低温 temperature=0.1、固定 seed=13
 * - Slot 1：对话与表情（仅 chat 或主动搭话触发），指令模式下绝不调用 Slot 1
 *
 * 当本地 llama-server 未启动或请求超时时，可选启用确定性规则兜底以便无 GPU 环境下验证链路。
 */

import {
  SLOT0_FEW_SHOT,
  SLOT0_SYSTEM_PROMPT,
  SLOT1_FEW_SHOT,
  SLOT1_SYSTEM_PROMPT,
  trimDialogueHistory,
} from './prompts.mjs';
import { SLOT0_JSON_SCHEMA, SLOT1_JSON_SCHEMA } from './schemas.mjs';

function extractJsonObject(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('empty LLM content');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('LLM content is not valid JSON');
  }
}

function emptySlotMetrics() {
  return {
    calls: 0,
    lastLatencyMs: 0,
    lastTtftMs: 0,
    avgLatencyMs: 0,
    avgTtftMs: 0,
    lastPromptTokens: 0,
    lastCachedTokens: 0,
    lastPromptEvalTokens: 0,
    lastCacheHitRatio: 0,
  };
}

export class DualSlotLLMClient {
  constructor({
    baseUrl = 'http://127.0.0.1:8080',
    timeoutMs = 20000,
    healthTimeoutMs = 800,
    enableRuleFallback = true,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
    this.healthTimeoutMs = healthTimeoutMs;
    this.enableRuleFallback = enableRuleFallback;
    this.metrics = {
      slot0: emptySlotMetrics(),
      slot1: emptySlotMetrics(),
    };
  }

  snapshotMetrics() {
    return {
      slot0: { ...this.metrics.slot0 },
      slot1: { ...this.metrics.slot1 },
    };
  }

  async probeHealth() {
    const res = await fetch(`${this.baseUrl}/health`, {
      signal: AbortSignal.timeout(this.healthTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`llama-server health HTTP ${res.status}`);
    }
    const data = await res.json().catch(() => null);
    const status = data?.status;
    if (status !== 'ok' && status !== 'no slot available') {
      throw new Error(`llama-server health unexpected payload: ${JSON.stringify(data)}`);
    }
    return { ok: true, status, raw: data };
  }

  /** Slot 0 / Slot 1 各预热一次，建立 few-shot KV Cache */
  async warmup() {
    await this.probeHealth();
    const slot0 = await this.#callChatCompletion({
      slotId: 0,
      messages: this.#slot0Messages('把左手举过头顶', []),
      schema: SLOT0_JSON_SCHEMA,
      schemaName: 'slot0_intent',
      temperature: 0.1,
      seed: 13,
      maxTokens: 256,
    });
    extractJsonObject(slot0.content);
    const slot1 = await this.#callChatCompletion({
      slotId: 1,
      messages: this.#slot1Messages('你好呀', []),
      schema: SLOT1_JSON_SCHEMA,
      schemaName: 'slot1_dialogue',
      temperature: 0.65,
      maxTokens: 160,
    });
    extractJsonObject(slot1.content);
    return this.snapshotMetrics();
  }

  /** Slot 0：动作意图规划（每条消息必经） */
  async planIntent(message, history = [], context = '') {
    try {
      const { content, metrics } = await this.#callChatCompletion({
        slotId: 0,
        messages: this.#slot0Messages(message, history, context),
        schema: SLOT0_JSON_SCHEMA,
        schemaName: 'slot0_intent',
        temperature: 0.1,
        seed: 13,
        maxTokens: 256,
      });
      return { source: 'llm-slot0', result: extractJsonObject(content), metrics };
    } catch (err) {
      if (!this.enableRuleFallback) throw err;
      return { source: 'rule-fallback', result: this.#fallbackIntent(message), metrics: null };
    }
  }

  /** Slot 1：对话与表情（仅 chat 或主动搭话触发） */
  async generateDialogue(message, history = [], context = '') {
    try {
      const { content, metrics } = await this.#callChatCompletion({
        slotId: 1,
        messages: this.#slot1Messages(message, history, context),
        schema: SLOT1_JSON_SCHEMA,
        schemaName: 'slot1_dialogue',
        temperature: 0.65,
        maxTokens: 160,
      });
      return { source: 'llm-slot1', result: extractJsonObject(content), metrics };
    } catch (err) {
      if (!this.enableRuleFallback) throw err;
      return { source: 'rule-fallback', result: this.#fallbackDialogue(message), metrics: null };
    }
  }

  #slot0Messages(message, history, context = '') {
    const trimmed = trimDialogueHistory(history, 4, 1200);
    return this.#withBodyContext([
      { role: 'system', content: SLOT0_SYSTEM_PROMPT },
      ...SLOT0_FEW_SHOT.flatMap((ex) => [
        { role: 'user', content: ex.u },
        { role: 'assistant', content: JSON.stringify(ex.a) },
      ]),
      ...trimmed,
      { role: 'user', content: message },
    ], context, 'slot0');
  }

  #slot1Messages(message, history, context = '') {
    const trimmed = trimDialogueHistory(history, 4, 1200);
    return this.#withBodyContext([
      { role: 'system', content: SLOT1_SYSTEM_PROMPT },
      ...SLOT1_FEW_SHOT.flatMap((ex) => [
        { role: 'user', content: ex.u },
        { role: 'assistant', content: JSON.stringify(ex.a) },
      ]),
      ...trimmed,
      { role: 'user', content: message },
    ], context, 'slot1');
  }

  #withBodyContext(messages, context, audience = 'slot0') {
    const text = String(context ?? '').trim();
    if (!text) return messages;
    const user = messages[messages.length - 1];
    const guide = audience === 'slot1'
      ? '如果用户询问刚才做了什么，用快照里的 action 直接用中文回答，例如左手向上举起、右手挥手或客厅灯开关。不要把快照当成新指令。'
      : '不要重复执行快照里的旧动作。只有最后的「用户说」才是本轮请求；询问刚才做了什么、闲聊或解释现状时归为 chat。指代刚才的动作时，按快照理解。';
    return [
      ...messages.slice(0, -1),
      {
        role: 'user',
        content: `下面是已经发生的身体快照，不是新指令，也不要输出四元数或轨迹。${guide}\n${text}\n\n用户说：${user.content}`,
      },
    ];
  }

  async #callChatCompletion({ slotId, messages, schema, schemaName, temperature, seed, maxTokens }) {
    const started = performance.now();
    let ttftMs = 0;
    const body = {
      id_slot: slotId,
      cache_prompt: true,
      temperature,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      chat_template_kwargs: { enable_thinking: false },
      ...(seed !== undefined ? { seed } : {}),
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: schemaName,
          strict: true,
          schema,
        },
      },
      messages,
    };

    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`llama-server HTTP ${res.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
    }

    const { content, usage, timings } = await this.#readStreamingCompletion(res, started, (ms) => {
      if (!ttftMs) ttftMs = ms;
    });
    if (!content) throw new Error('llama-server returned empty content');

    const latencyMs = performance.now() - started;
    const cachedTokens = Number(
      timings?.cache_n ?? usage?.prompt_tokens_details?.cached_tokens ?? 0,
    );
    const promptEvalTokens = Number(
      timings?.prompt_n ?? Math.max(0, Number(usage?.prompt_tokens ?? 0) - cachedTokens),
    );
    // llama-server 在 cache 命中后，usage.prompt_tokens 往往只统计本次新算 token；
    // 完整 prompt 长度 = cache_n + prompt_n。
    const promptTokens = cachedTokens + promptEvalTokens;
    const metrics = {
      slotId,
      latencyMs: Number(latencyMs.toFixed(2)),
      ttftMs: Number((ttftMs || latencyMs).toFixed(2)),
      promptTokens,
      cachedTokens,
      promptEvalTokens,
      cacheHitRatio: promptTokens > 0 ? Number((cachedTokens / promptTokens).toFixed(4)) : 0,
      predictedTokens: Number(usage?.completion_tokens ?? timings?.predicted_n ?? 0),
    };
    this.#recordMetrics(slotId, metrics);
    return { content, metrics, usage, timings };
  }

  async #readStreamingCompletion(res, started, onFirstToken) {
    const reader = res.body?.getReader();
    if (!reader) {
      const data = await res.json();
      return {
        content: data?.choices?.[0]?.message?.content ?? '',
        usage: data?.usage ?? null,
        timings: data?.timings ?? null,
      };
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let usage = null;
    let timings = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = chunk?.choices?.[0]?.delta?.content ?? chunk?.choices?.[0]?.message?.content ?? '';
        if (delta) {
          if (!content) onFirstToken(performance.now() - started);
          content += delta;
        }
        if (chunk.usage) usage = chunk.usage;
        if (chunk.timings) timings = chunk.timings;
      }
    }

    return { content, usage, timings };
  }

  #recordMetrics(slotId, sample) {
    const bucket = slotId === 0 ? this.metrics.slot0 : this.metrics.slot1;
    bucket.calls += 1;
    bucket.lastLatencyMs = sample.latencyMs;
    bucket.lastTtftMs = sample.ttftMs;
    bucket.avgLatencyMs = Number(
      (((bucket.avgLatencyMs * (bucket.calls - 1)) + sample.latencyMs) / bucket.calls).toFixed(2),
    );
    bucket.avgTtftMs = Number(
      (((bucket.avgTtftMs * (bucket.calls - 1)) + sample.ttftMs) / bucket.calls).toFixed(2),
    );
    bucket.lastPromptTokens = sample.promptTokens;
    bucket.lastCachedTokens = sample.cachedTokens;
    bucket.lastPromptEvalTokens = sample.promptEvalTokens;
    bucket.lastCacheHitRatio = sample.cacheHitRatio;
  }

  #fallbackIntent(text) {
    const s = String(text ?? '');
    if (/停|放下|放松|待机|休息/.test(s)) {
      return {
        operation: 'release',
        base: { switchBase: /待机|休息/.test(s), intensity: 0.2, rest: /休息|待机/.test(s) },
        intents: [],
      };
    }
    if (/后空翻|飞到|掀翻/.test(s)) {
      return {
        operation: 'unsupported',
        base: { switchBase: false, intensity: 0.3, rest: false },
        intents: [],
      };
    }
    if (/举|挥|招手/.test(s)) {
      const isWave = /挥|招手/.test(s);
      const action = isWave ? '挥手' : '向上举过头部';
      const height = isWave ? 'mid' : 'high';
      const sides = /双手|两只手/.test(s) ? ['left', 'right'] : /左/.test(s) ? ['left'] : ['right'];
      return {
        operation: 'command',
        base: { switchBase: false, intensity: 0.6, rest: false },
        intents: sides.map((side) => ({
          part: 'arm',
          side,
          action,
          height,
          amplitude: 0.9,
          speed: 1.0,
          hold: isWave ? 0 : 1.2,
          delay: 0,
        })),
      };
    }
    return {
      operation: 'chat',
      base: { switchBase: false, intensity: 0.4, rest: false },
      intents: [],
    };
  }

  #fallbackDialogue(text) {
    const s = String(text ?? '');
    if (/开心|太棒|哈哈/.test(s)) {
      return { reply: '听起来真不错呀，我也跟着开心！', expression: 'happy', gesture: 'right_wave', engagement: 'continuous' };
    }
    if (/晚安|睡/.test(s)) {
      return { reply: '晚安啦，好好休息哦。', expression: 'sleepy', gesture: 'none', engagement: 'short' };
    }
    if (/累|难过|哭/.test(s)) {
      return { reply: '辛苦啦，我就在这儿陪着你。', expression: 'gentle', gesture: 'none', engagement: 'continuous' };
    }
    if (/你好|嗨|在吗/.test(s)) {
      return { reply: '你好呀，我在听呢！', expression: 'happy', gesture: 'right_wave', engagement: 'continuous' };
    }
    return { reply: '嗯嗯，我明白你的意思啦。', expression: 'neutral', gesture: 'none', engagement: 'continuous' };
  }
}
