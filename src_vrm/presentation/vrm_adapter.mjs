/**
 * 第 1 层：交互与呈现层 — @pixiv/three-vrm 姿态、表情与口型写入适配器。
 *
 * 这层是纯粹的“哑终端”：不参与任何意图解析或运动学求解，
 * 只负责把算好的 53 骨四元数、根位移、13 种情绪权重与 5 元音口型权重写入 VRM 实例。
 */

import { BONE_NAMES_53 } from '../assets/schema.mjs';

export const EMOTION_CHANNELS = Object.freeze([
  'neutral',
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
  'blink',
]);

export const LIP_SYNC_CHANNELS = Object.freeze(['aa', 'ih', 'ou', 'ee', 'oh']);

/** 说话时适度抑制会牵动嘴部的情绪通道，避免与口型叠加穿模 */
const MOUTH_AFFECTED_EMOTIONS = Object.freeze(new Set(['happy', 'angry', 'sad', 'relaxed', 'surprised']));

function clamp01(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/**
 * 归一化五元音口型权重：保证非负且总和 <= 1.0。
 * @param {object|null|undefined} raw
 * @returns {{ aa: number, ih: number, ou: number, ee: number, oh: number }}
 */
export function normalizeLipWeights(raw) {
  const out = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  if (!raw || typeof raw !== 'object') return out;
  let sum = 0;
  for (const ch of LIP_SYNC_CHANNELS) {
    const v = clamp01(raw[ch]);
    out[ch] = v;
    sum += v;
  }
  if (sum > 1) {
    const scale = 1 / sum;
    for (const ch of LIP_SYNC_CHANNELS) {
      out[ch] *= scale;
    }
  }
  return out;
}

/**
 * 将单帧控制输出写入 @pixiv/three-vrm 对象。
 * @param {object} vrm - Three.js 加载的 VRM 实例（含 humanoid 与 expressionManager）
 * @param {object} frameOutput - MotionController.step() 的返回值，可选附带 lipWeights
 * @param {object} [options]
 * @param {number} [options.mouthSuppressFactor=0.68] - 说话时对嘴部相关情绪通道的抑制系数
 * @param {number} [options.speakingThreshold=0.05] - 判定为发声中的口型总能量阈值
 */
export function applyFrameToVRM(vrm, frameOutput, options = {}) {
  if (!vrm || !frameOutput?.pose) return;

  const { pose, expressionWeights, lipWeights, gaze } = frameOutput;
  const humanoid = vrm.humanoid;

  if (humanoid?.getNormalizedBoneNode) {
    // 写入根位移（hips）
    const hips = humanoid.getNormalizedBoneNode('hips');
    if (hips?.position && pose.rootPos) {
      hips.position.set(pose.rootPos[0], pose.rootPos[1], pose.rootPos[2]);
    }
    // 写入 53 根骨骼的四元数
    for (let i = 0; i < BONE_NAMES_53.length; i++) {
      const boneName = BONE_NAMES_53[i];
      const q = pose.rotations[i];
      if (!q) continue;
      const node = humanoid.getNormalizedBoneNode(boneName);
      if (node?.quaternion) {
        node.quaternion.set(q[0], q[1], q[2], q[3]);
      }
    }

    // 可选写入眼球微动（gaze: { yaw, pitch }，弧度）
    if (gaze && (Number.isFinite(gaze.yaw) || Number.isFinite(gaze.pitch))) {
      const yaw = Number.isFinite(gaze.yaw) ? gaze.yaw : 0;
      const pitch = Number.isFinite(gaze.pitch) ? gaze.pitch : 0;
      for (const eyeName of ['leftEye', 'rightEye']) {
        const eyeNode = humanoid.getNormalizedBoneNode(eyeName);
        if (eyeNode?.rotation) {
          eyeNode.rotation.y = yaw;
          eyeNode.rotation.x = pitch;
        }
      }
    }
  }

  // 写入面部表情与口型权重
  const exprMgr = vrm.expressionManager;
  if (exprMgr?.setValue && (expressionWeights || lipWeights)) {
    const normLip = normalizeLipWeights(lipWeights);
    const lipSum = LIP_SYNC_CHANNELS.reduce((acc, ch) => acc + normLip[ch], 0);
    const speakingThreshold = Number.isFinite(options.speakingThreshold) ? options.speakingThreshold : 0.05;
    const suppressFactor = Number.isFinite(options.mouthSuppressFactor)
      ? Math.max(0.2, Math.min(1, options.mouthSuppressFactor))
      : 0.68;
    const isSpeaking = lipSum > speakingThreshold;

    if (expressionWeights) {
      for (const ch of EMOTION_CHANNELS) {
        let weight = clamp01(expressionWeights[ch] ?? 0);
        if (isSpeaking && MOUTH_AFFECTED_EMOTIONS.has(ch)) {
          weight *= suppressFactor;
        }
        exprMgr.setValue(ch, weight);
      }
    }

    for (const ch of LIP_SYNC_CHANNELS) {
      exprMgr.setValue(ch, normLip[ch]);
    }

    exprMgr.update?.();
  }
}
