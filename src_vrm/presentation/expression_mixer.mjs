/**
 * 第 1 层：交互与呈现层 — 轻量表情混合器（VA 二维坐标 + 自然眨眼 + 眼球微动 + 指数平滑）。
 *
 * 独立于身体 .bin 轨迹与 LLM 推理，零显存开销。
 * 特性：
 * - 复用 decision/intent_encoder.mjs 的 EXPRESSION_VA_MAP（Valence-Arousal）
 * - 随机自然眨眼（2.5~5.5s 间隔，约 150ms 闭合回弹，偶发双连眨）
 * - 轻微眼球微动（Saccade / Gaze Drift），说话时略微活跃
 * - 一阶指数平滑（默认 tau=0.26s，落在 0.2~0.4s 区间），避免句间突跳
 * - 说话结束后的情绪余韵（默认 400ms）后平滑回落到基线/neutral
 */

import { EXPRESSION_TO_VRM } from '../assets/schema.mjs';
import { expressionToVA } from '../decision/intent_encoder.mjs';
import { EMOTION_CHANNELS } from './vrm_adapter.mjs';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function createZeroEmotions() {
  return {
    neutral: 0,
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    blink: 0,
  };
}

/** 轻量可确定性伪随机（便于测试） */
function defaultRng() {
  return Math.random();
}

export class ExpressionMixer {
  /**
   * @param {object} [options]
   * @param {number} [options.smoothTauSec=0.26] - 指数平滑时间常数（0.2~0.4s）
   * @param {number} [options.lingerMs=400] - 说话结束后保留情绪余韵的时长（300~500ms）
   * @param {function} [options.rng] - 随机数生成函数 [0, 1)
   */
  constructor({
    smoothTauSec = 0.26,
    lingerMs = 400,
    rng = defaultRng,
  } = {}) {
    this.smoothTauSec = clamp(smoothTauSec, 0.2, 0.4);
    this.lingerSec = clamp(lingerMs, 0, 2000) / 1000;
    this.rng = rng;

    this.baseExpression = 'neutral';
    this.targetExpression = 'neutral';
    this.currentWeights = { ...createZeroEmotions(), neutral: 1.0 };
    this.va = [0, 0];

    // 自然眨眼状态机
    this.blinkTimerSec = this.#nextBlinkInterval(0);
    this.blinkPhaseSec = 0;
    this.blinkDurationSec = 0.15;
    this.isBlinking = false;
    this.pendingDoubleBlink = false;

    // 眼球微动（Saccade / Gaze Drift）
    this.gaze = { yaw: 0, pitch: 0 };
    this.targetGaze = { yaw: 0, pitch: 0 };
    this.gazeTimerSec = 1.2;

    // 说话状态与情绪余韵
    this.wasSpeaking = false;
    this.lingerTimerSec = 0;
  }

  /**
   * 设置目标情绪（可指定是否作为常驻基线，还是临时说话情绪）。
   * @param {string} expression - EXPRESSION_ENUM 中的情绪名
   * @param {object} [opts]
   * @param {boolean} [opts.asBase=false]
   */
  setExpression(expression, { asBase = false } = {}) {
    const valid = EXPRESSION_TO_VRM[expression] ? expression : 'neutral';
    this.targetExpression = valid;
    if (asBase) {
      this.baseExpression = valid;
    }
    this.lingerTimerSec = this.lingerSec;
  }

  /**
   * 直接按 VA 二维坐标偏置目标表情（用于连续过渡/微表情）。
   * @param {number} valence - [-1, 1]
   * @param {number} arousal - [-1, 1]
   */
  setTargetVA(valence, arousal) {
    this.va = [clamp(valence, -1, 1), clamp(arousal, -1, 1)];
  }

  #nextBlinkInterval(arousal = 0) {
    // arousal 越高眨眼略快，sleepy/低 arousal 略慢
    const base = 2.5 + this.rng() * 3.0; // 2.5 ~ 5.5s
    const scale = clamp(1 - arousal * 0.18, 0.72, 1.3);
    return base * scale;
  }

  #stepBlink(dt, arousal, baselineBlink) {
    if (this.isBlinking) {
      this.blinkPhaseSec += dt;
      if (this.blinkPhaseSec >= this.blinkDurationSec) {
        this.isBlinking = false;
        this.blinkPhaseSec = 0;
        if (this.pendingDoubleBlink) {
          this.pendingDoubleBlink = false;
          this.blinkTimerSec = 0.08 + this.rng() * 0.06;
        } else {
          this.blinkTimerSec = this.#nextBlinkInterval(arousal);
        }
      }
    } else {
      this.blinkTimerSec -= dt;
      if (this.blinkTimerSec <= 0) {
        this.isBlinking = true;
        this.blinkPhaseSec = 0;
        this.blinkDurationSec = 0.14 + this.rng() * 0.04;
        // 15% 概率触发双连眨
        this.pendingDoubleBlink = this.rng() < 0.15;
      }
    }

    const pulse = this.isBlinking
      ? Math.sin((this.blinkPhaseSec / Math.max(0.05, this.blinkDurationSec)) * Math.PI)
      : 0;
    return clamp(baselineBlink + (1 - baselineBlink) * pulse, 0, 1);
  }

  #stepGaze(dt, isSpeaking, arousal) {
    this.gazeTimerSec -= dt;
    if (this.gazeTimerSec <= 0) {
      const amp = isSpeaking ? 0.055 : 0.032;
      this.targetGaze = {
        yaw: (this.rng() * 2 - 1) * amp,
        pitch: (this.rng() * 2 - 1) * (amp * 0.65),
      };
      const baseWait = isSpeaking ? 0.7 + this.rng() * 1.1 : 1.5 + this.rng() * 2.2;
      this.gazeTimerSec = baseWait * clamp(1 - arousal * 0.15, 0.75, 1.25);
    }

    const alpha = 1 - Math.exp(-dt / 0.12);
    this.gaze.yaw += (this.targetGaze.yaw - this.gaze.yaw) * alpha;
    this.gaze.pitch += (this.targetGaze.pitch - this.gaze.pitch) * alpha;
    return { yaw: this.gaze.yaw, pitch: this.gaze.pitch };
  }

  /**
   * 推进一帧表情混合器。
   * @param {number} dt - 帧步长（秒）
   * @param {object} [opts]
   * @param {boolean} [opts.isSpeaking=false]
   * @returns {{ expression: string, weights: object, va: [number, number], gaze: { yaw: number, pitch: number } }}
   */
  step(dt = 0.05, { isSpeaking = false } = {}) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.2, dt) : 0.05;

    // 说话结束后保留余韵，再平滑回落到 baseExpression
    if (isSpeaking) {
      this.wasSpeaking = true;
      this.lingerTimerSec = this.lingerSec;
    } else if (this.wasSpeaking) {
      this.lingerTimerSec -= safeDt;
      if (this.lingerTimerSec <= 0) {
        this.wasSpeaking = false;
        this.targetExpression = this.baseExpression;
      }
    }

    const targetVA = expressionToVA(this.targetExpression);
    const vaAlpha = 1 - Math.exp(-safeDt / this.smoothTauSec);
    this.va = [
      this.va[0] + (targetVA[0] - this.va[0]) * vaAlpha,
      this.va[1] + (targetVA[1] - this.va[1]) * vaAlpha,
    ];

    const preset = EXPRESSION_TO_VRM[this.targetExpression] ?? EXPRESSION_TO_VRM.neutral;
    const baselineBlink = clamp(preset.blink ?? 0, 0, 0.85);
    const arousal = this.va[1];

    // 情绪通道一阶指数平滑（0.2~0.4s）
    const smoothAlpha = 1 - Math.exp(-safeDt / this.smoothTauSec);
    for (const ch of EMOTION_CHANNELS) {
      if (ch === 'blink') continue;
      const tgt = clamp(preset[ch] ?? 0, 0, 1);
      this.currentWeights[ch] += (tgt - this.currentWeights[ch]) * smoothAlpha;
    }

    // 自然眨眼（在 sleepy/shy 等基线权重上叠加）
    this.currentWeights.blink = this.#stepBlink(safeDt, arousal, baselineBlink);

    // 眼球微动
    const gaze = this.#stepGaze(safeDt, isSpeaking, arousal);

    return {
      expression: this.targetExpression,
      weights: { ...this.currentWeights },
      va: [this.va[0], this.va[1]],
      gaze,
    };
  }
}
