/**
 * 第 1 层：交互与呈现层 — 轻量音频能量/频谱口型驱动器（独立于身体 .bin）。
 *
 * 将 Web Audio AnalyserNode 提取的时域 RMS 音量与低/中/高频能量带
 * 映射为 VRM 5 元音口型权重 { aa, ih, ou, ee, oh }，并做快开慢闭平滑。
 */

import { LIP_SYNC_CHANNELS, normalizeLipWeights } from './vrm_adapter.mjs';

export function createEmptyLipWeights() {
  return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
}

/**
 * 从单帧音频特征计算目标并平滑后的口型权重。
 * @param {object} params
 * @param {number} [params.rms=0] - 归一化时域 RMS 音量 [0, 1]
 * @param {{ low?: number, mid?: number, high?: number }} [params.bands] - 归一化频段能量 [0, 1]
 * @param {object} [params.prevWeights] - 上一帧口型权重
 * @param {number} [params.dt=0.05] - 帧间隔（秒）
 * @param {number} [params.silenceThreshold=0.02] - 静音门限
 * @param {number} [params.attackRate=18] - 张嘴平滑速率（1/s，越大越跟手）
 * @param {number} [params.releaseRate=10] - 闭嘴平滑速率（1/s）
 * @param {number} [params.gain=3.2] - RMS 到开口度的放大系数
 */
export function extractLipWeightsFromEnergy({
  rms = 0,
  bands = {},
  prevWeights = null,
  dt = 0.05,
  silenceThreshold = 0.02,
  attackRate = 18,
  releaseRate = 10,
  gain = 3.2,
} = {}) {
  const prev = prevWeights ?? createEmptyLipWeights();
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.2, dt) : 0.05;
  const energy = Number.isFinite(rms) ? Math.max(0, rms) : 0;

  let target = createEmptyLipWeights();
  if (energy >= silenceThreshold) {
    const open = Math.max(0, Math.min(1, (energy - silenceThreshold) * gain));
    const low = Math.max(0, Number.isFinite(bands.low) ? bands.low : energy * 0.45);
    const mid = Math.max(0, Number.isFinite(bands.mid) ? bands.mid : energy * 0.4);
    const high = Math.max(0, Number.isFinite(bands.high) ? bands.high : energy * 0.15);
    const bandSum = low + mid + high;

    if (bandSum > 1e-6) {
      const nl = low / bandSum;
      const nm = mid / bandSum;
      const nh = high / bandSum;
      target = normalizeLipWeights({
        aa: open * (0.25 + nm * 0.85),
        oh: open * (nl * 0.85),
        ou: open * (nl * 0.35),
        ee: open * (nh * 0.6 + nm * 0.2),
        ih: open * (nh * 0.55),
      });
    } else {
      target.aa = open;
    }
  }

  const next = createEmptyLipWeights();
  for (const ch of LIP_SYNC_CHANNELS) {
    const p = Number.isFinite(prev[ch]) ? prev[ch] : 0;
    const t = target[ch];
    const rate = t > p ? attackRate : releaseRate;
    const alpha = 1 - Math.exp(-rate * safeDt);
    next[ch] = p + (t - p) * alpha;
    if (next[ch] < 0.002) next[ch] = 0;
  }

  return normalizeLipWeights(next);
}

/**
 * 从 AnalyserNode 的 Uint8Array 时域/频域缓冲计算 RMS 与低/中/高频能量带。
 * @param {Uint8Array} timeDomainBytes - analyser.getByteTimeDomainData()
 * @param {Uint8Array} [freqBytes] - analyser.getByteFrequencyData()
 */
export function computeAudioFeatures(timeDomainBytes, freqBytes = null) {
  let sqSum = 0;
  const n = timeDomainBytes?.length ?? 0;
  for (let i = 0; i < n; i++) {
    const centered = (timeDomainBytes[i] - 128) / 128;
    sqSum += centered * centered;
  }
  const rms = n > 0 ? Math.sqrt(sqSum / n) : 0;

  let low = 0;
  let mid = 0;
  let high = 0;
  const fn = freqBytes?.length ?? 0;
  if (fn > 0) {
    const lowEnd = Math.max(1, Math.floor(fn * 0.14));
    const midEnd = Math.max(lowEnd + 1, Math.floor(fn * 0.45));
    for (let i = 0; i < fn; i++) {
      const v = freqBytes[i] / 255;
      if (i < lowEnd) low += v;
      else if (i < midEnd) mid += v;
      else high += v;
    }
    low /= lowEnd;
    mid /= midEnd - lowEnd;
    high /= Math.max(1, fn - midEnd);
  }

  return { rms, bands: { low, mid, high } };
}
