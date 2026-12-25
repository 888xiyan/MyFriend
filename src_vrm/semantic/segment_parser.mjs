/**
 * 第 3 层：语义与对话层 — 4B on SGLang 流式内联标签切句解析器。
 *
 * 将形如：
 *   [exp:gentle][g:right_wave]没关系，我们慢慢来。[exp:happy]你今天想先聊什么？
 * 的流式文本解析为带白名单校验的 SpeechSegment 队列项。
 *
 * 特点：
 * - 支持任意 chunk 边界切片（标签跨 chunk 也不会丢）
 * - 用 EXPRESSION_ENUM / GESTURE_ENUM 严格过滤，非法/缺失标签沿用上一句表情
 * - 绑定 turn_id / epoch / seg_id，便于前端打断时按 epoch 丢弃旧句
 */

import { EXPRESSION_ENUM, GESTURE_ENUM } from '../assets/schema.mjs';

const EXP_SET = new Set(EXPRESSION_ENUM);
const GESTURE_SET = new Set(GESTURE_ENUM);
const SENTENCE_END_RE = /[。！？!?；;\n]/;
const TAG_RE = /^\[(exp|g):([a-zA-Z0-9_-]+)\]/;

export class StreamingSegmentParser {
  /**
   * @param {object} [options]
   * @param {string} [options.turnId='turn_0']
   * @param {number} [options.epoch=0]
   * @param {string} [options.defaultExpression='neutral']
   * @param {number} [options.maxCharsPerSegment=48]
   */
  constructor({
    turnId = 'turn_0',
    epoch = 0,
    defaultExpression = 'neutral',
    maxCharsPerSegment = 48,
  } = {}) {
    this.turnId = turnId;
    this.epoch = epoch;
    this.currentExpression = EXP_SET.has(defaultExpression) ? defaultExpression : 'neutral';
    this.pendingGesture = 'none';
    this.maxCharsPerSegment = Math.max(12, maxCharsPerSegment);
    this.segId = 0;
    this.buffer = '';
    this.textBuf = '';
  }

  #emitSegment(out, text) {
    const clean = text.trim();
    if (!clean) return;
    out.push({
      turn_id: this.turnId,
      epoch: this.epoch,
      seg_id: this.segId++,
      text: clean,
      expression: this.currentExpression,
      gesture: this.pendingGesture,
    });
    this.pendingGesture = 'none';
  }

  #applyTag(kind, rawValue) {
    const value = String(rawValue ?? '').trim().toLowerCase();
    if (kind === 'exp' && EXP_SET.has(value)) {
      this.currentExpression = value;
    } else if (kind === 'g' && GESTURE_SET.has(value)) {
      this.pendingGesture = value;
    }
  }

  /**
   * 推入一段流式文本 chunk，返回本批切出的完整 SpeechSegment 数组。
   * @param {string} chunk
   * @returns {Array<{ turn_id: string, epoch: number, seg_id: number, text: string, expression: string, gesture: string }>}
   */
  push(chunk) {
    if (chunk) this.buffer += String(chunk);
    const out = [];

    while (this.buffer.length > 0) {
      const ch = this.buffer[0];

      // 尝试解析内联标签 [exp:xx] / [g:xx]
      if (ch === '[') {
        const closeIdx = this.buffer.indexOf(']');
        if (closeIdx === -1) {
          // 标签可能跨 chunk，等待后续数据（但避免异常超长无闭合括号卡死）
          if (this.buffer.length < 32) break;
        } else {
          const candidate = this.buffer.slice(0, closeIdx + 1);
          const match = TAG_RE.exec(candidate);
          if (match) {
            // 若新标签前已有累积文本，先冲刷出上一句，避免表情提前串到前一句
            if (this.textBuf.trim().length > 0) {
              this.#emitSegment(out, this.textBuf);
              this.textBuf = '';
            }
            this.#applyTag(match[1], match[2]);
            this.buffer = this.buffer.slice(closeIdx + 1);
            continue;
          }
          // 不是合法控制标签，当作普通文本消费
          this.textBuf += candidate;
          this.buffer = this.buffer.slice(closeIdx + 1);
          continue;
        }
      }

      this.textBuf += ch;
      this.buffer = this.buffer.slice(1);

      if (SENTENCE_END_RE.test(ch) || this.textBuf.length >= this.maxCharsPerSegment) {
        this.#emitSegment(out, this.textBuf);
        this.textBuf = '';
      }
    }

    return out;
  }

  /** 流结束时冲刷残留缓冲 */
  flush() {
    const out = [];
    if (this.buffer.length > 0) {
      // 尽量再消费可能残留的完整标签
      const tail = this.buffer;
      this.buffer = '';
      if (!TAG_RE.test(tail)) {
        this.textBuf += tail;
      } else {
        const m = TAG_RE.exec(tail);
        if (m) this.#applyTag(m[1], m[2]);
        const rest = tail.slice(m[0].length);
        this.textBuf += rest;
      }
    }
    if (this.textBuf.trim().length > 0) {
      this.#emitSegment(out, this.textBuf);
      this.textBuf = '';
    }
    return out;
  }
}

/** 一次性解析完整带标签文本为 SpeechSegment 数组 */
export function parseTaggedSegments(text, options = {}) {
  const parser = new StreamingSegmentParser(options);
  return [...parser.push(text), ...parser.flush()];
}
