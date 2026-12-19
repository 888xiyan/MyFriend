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

export class DualSlotLLMClient {
  constructor({
    baseUrl = 'http://127.0.0.1:8080',
    timeoutMs = 8000,
    enableRuleFallback = true,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
    this.enableRuleFallback = enableRuleFallback;
  }

  /** Slot 0：动作意图规划（每条消息必经） */
  async planIntent(message, history = []) {
    const trimmed = trimDialogueHistory(history, 4, 1200);
    const messages = [
      { role: 'system', content: SLOT0_SYSTEM_PROMPT },
      ...SLOT0_FEW_SHOT.flatMap((ex) => [
        { role: 'user', content: ex.u },
        { role: 'assistant', content: JSON.stringify(ex.a) },
      ]),
      ...trimmed,
      { role: 'user', content: message },
    ];

    try {
      const content = await this.#callChatCompletion({
        slotId: 0,
        messages,
        schema: SLOT0_JSON_SCHEMA,
        temperature: 0.1,
        seed: 13,
      });
      return { source: 'llm-slot0', result: JSON.parse(content) };
    } catch (err) {
      if (!this.enableRuleFallback) throw err;
      return { source: 'rule-fallback', result: this.#fallbackIntent(message) };
    }
  }

  /** Slot 1：对话与表情（仅 chat 或主动搭话触发） */
  async generateDialogue(message, history = []) {
    const trimmed = trimDialogueHistory(history, 4, 1200);
    const messages = [
      { role: 'system', content: SLOT1_SYSTEM_PROMPT },
      ...SLOT1_FEW_SHOT.flatMap((ex) => [
        { role: 'user', content: ex.u },
        { role: 'assistant', content: JSON.stringify(ex.a) },
      ]),
      ...trimmed,
      { role: 'user', content: message },
    ];

    try {
      const content = await this.#callChatCompletion({
        slotId: 1,
        messages,
        schema: SLOT1_JSON_SCHEMA,
        temperature: 0.65,
      });
      return { source: 'llm-slot1', result: JSON.parse(content) };
    } catch (err) {
      if (!this.enableRuleFallback) throw err;
      return { source: 'rule-fallback', result: this.#fallbackDialogue(message) };
    }
  }

  async #callChatCompletion({ slotId, messages, schema, temperature, seed }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const body = {
        id_slot: slotId,
        cache_prompt: true,
        temperature,
        ...(seed !== undefined ? { seed } : {}),
        response_format: {
          type: 'json_object',
          schema,
        },
        messages,
      };
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`llama-server HTTP ${res.status}`);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content) throw new Error('llama-server returned empty content');
      return content;
    } finally {
      clearTimeout(timer);
    }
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
