/**
 * 第 5 层：资产与协议层 — 二进制轨迹库（.bin）解析、查表与程序化占位生成。
 *
 * 设计对应：
 * - codes.bin: 48 段 × 80 帧 × 178 维（旋转矢量 + 根位移）
 * - idle.bin: 13 段待机循环
 * - trajectories/*.bin: 局部动作片段 + JSON 元数据（起止帧、骨骼掩码、骨架哈希）
 */

import { readFile } from 'node:fs/promises';
import {
  BONE_NAMES_53,
  BASE_CODE_COUNT,
  BASE_FRAMES_PER_CODE,
  BASE_FRAME_DIM,
  IDLE_SEGMENT_COUNT,
  SAMPLE_RATE_HZ,
  EXPECTED_SKELETON_HASH,
  validateAssetMetadata,
} from './schema.mjs';
import { rotVecToQuat } from '../motion/quat.mjs';

/** 将 178 维单帧向量解码为 53 骨四元数 + 根位移 */
export function decodeFrameVector(frameVec, boneCount = BONE_NAMES_53.length) {
  const rotations = new Array(boneCount);
  for (let i = 0; i < boneCount; i++) {
    const base = i * 3;
    const rx = frameVec[base] ?? 0;
    const ry = frameVec[base + 1] ?? 0;
    const rz = frameVec[base + 2] ?? 0;
    rotations[i] = rotVecToQuat([rx, ry, rz]);
  }
  const posOffset = boneCount * 3; // 159
  const rootPos = [
    frameVec[posOffset] ?? 0,
    frameVec[posOffset + 1] ?? 0.92,
    frameVec[posOffset + 2] ?? 0,
  ];
  return { rootPos, rotations };
}

/** 从磁盘加载 Float32 二进制轨迹文件 */
export async function loadBinaryFloat32(filePath) {
  const buf = await readFile(filePath);
  const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(copy);
}

/** 内存轨迹库：支持查表采样底座原型、待机片段与局部动作轨道 */
export class TrajectoryStore {
  constructor() {
    this.meta = {
      sampleRateHz: SAMPLE_RATE_HZ,
      boneCount: BONE_NAMES_53.length,
      skeletonHash: EXPECTED_SKELETON_HASH,
      frameDim: BASE_FRAME_DIM,
    };
    this.baseCodes = null;    // Float32Array: 48 * 80 * 178
    this.idleSegments = [];   // Array<{ id, frames, data }>
    this.localClips = new Map(); // clipId -> { meta, data: Float32Array, mask: Set<string> }
  }

  /** 从真实二进制文件和 JSON 元数据加载 */
  async loadBaseCodes(binPath, meta) {
    if (meta) validateAssetMetadata(meta);
    const data = await loadBinaryFloat32(binPath);
    const expectedLen = BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM;
    if (data.length !== expectedLen) {
      throw new Error(`codes.bin size mismatch: expected ${expectedLen} floats, got ${data.length}`);
    }
    this.baseCodes = data;
  }

  /** 注册一段局部动作轨迹 */
  registerLocalClip(clipId, meta, data) {
    validateAssetMetadata(meta);
    this.localClips.set(clipId, {
      meta,
      data,
      frameCount: meta.frameCount ?? Math.floor(data.length / BASE_FRAME_DIM),
      mask: new Set(meta.boneMask ?? BONE_NAMES_53),
    });
  }

  /** 采样底座原型 (codeId ∈ [0, 47], frameIdx ∈ [0, 79]) */
  sampleBaseCode(codeId, frameIdx) {
    const c = Math.max(0, Math.min(BASE_CODE_COUNT - 1, codeId | 0));
    const f = ((frameIdx | 0) % BASE_FRAMES_PER_CODE + BASE_FRAMES_PER_CODE) % BASE_FRAMES_PER_CODE;
    if (!this.baseCodes) {
      return this.#synthesizeFallbackPose(c, f);
    }
    const offset = (c * BASE_FRAMES_PER_CODE + f) * BASE_FRAME_DIM;
    return decodeFrameVector(this.baseCodes.subarray(offset, offset + BASE_FRAME_DIM));
  }

  /** 采样待机片段 (segmentId ∈ [0, 12]) */
  sampleIdle(segmentId, frameIdx) {
    const s = Math.max(0, Math.min(IDLE_SEGMENT_COUNT - 1, segmentId | 0));
    const seg = this.idleSegments[s];
    if (!seg) {
      return this.#synthesizeFallbackPose(s + 100, frameIdx);
    }
    const f = ((frameIdx | 0) % seg.frames + seg.frames) % seg.frames;
    const offset = f * BASE_FRAME_DIM;
    return decodeFrameVector(seg.data.subarray(offset, offset + BASE_FRAME_DIM));
  }

  /** 采样局部动作轨道，返回 { pose, mask, done } */
  sampleLocalClip(clipId, localFrame, cycles = 1) {
    const clip = this.localClips.get(clipId);
    if (!clip) return null;
    const totalFrames = clip.frameCount * Math.max(1, Math.min(4, cycles | 0));
    const clamped = Math.min(localFrame | 0, totalFrames - 1);
    const f = clamped % clip.frameCount;
    const offset = f * BASE_FRAME_DIM;
    return {
      pose: decodeFrameVector(clip.data.subarray(offset, offset + BASE_FRAME_DIM)),
      mask: clip.mask,
      progress: totalFrames > 1 ? clamped / (totalFrames - 1) : 1,
      done: localFrame >= totalFrames,
    };
  }

  /** 初始化轻量的确定性演示轨迹库（未挂载外部 .bin 资产时用于联调与冒烟测试） */
  initSyntheticDefaults() {
    const total = BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM;
    this.baseCodes = new Float32Array(total);
    for (let c = 0; c < BASE_CODE_COUNT; c++) {
      const phaseSeed = (c * 0.73) % (Math.PI * 2);
      for (let f = 0; f < BASE_FRAMES_PER_CODE; f++) {
        const t = (f / BASE_FRAMES_PER_CODE) * Math.PI * 2;
        const off = (c * BASE_FRAMES_PER_CODE + f) * BASE_FRAME_DIM;
        // 轻微呼吸与躯干摆动
        this.baseCodes[off + 1 * 3 + 0] = Math.sin(t + phaseSeed) * 0.04; // spine pitch
        this.baseCodes[off + 2 * 3 + 2] = Math.cos(t + phaseSeed) * 0.03; // chest roll
        this.baseCodes[off + 5 * 3 + 1] = Math.sin(t * 0.5 + phaseSeed) * 0.06; // head yaw
        // 自然站立高度
        this.baseCodes[off + 159 + 1] = 0.92 + Math.sin(t * 2) * 0.008;
      }
    }

    this.idleSegments = Array.from({ length: IDLE_SEGMENT_COUNT }, (_, s) => {
      const frames = 60;
      const data = new Float32Array(frames * BASE_FRAME_DIM);
      for (let f = 0; f < frames; f++) {
        const t = (f / frames) * Math.PI * 2;
        const off = f * BASE_FRAME_DIM;
        data[off + 1 * 3 + 0] = Math.sin(t) * (0.02 + s * 0.002);
        data[off + 5 * 3 + 0] = Math.cos(t + s) * 0.03;
        data[off + 159 + 1] = 0.92 + Math.sin(t) * 0.004;
      }
      return { id: s, frames, data };
    });

    // 注册两个常见局部动作片段（举手 / 挥手）
    this.#registerSyntheticArmClip('left-向上举过头部', 'left', 1.9, 0.25);
    this.#registerSyntheticArmClip('right-向上举过头部', 'right', -1.9, 0.25);
    this.#registerSyntheticArmClip('left-挥手', 'left', 1.4, 0.55);
    this.#registerSyntheticArmClip('right-挥手', 'right', -1.4, 0.55);
  }

  #registerSyntheticArmClip(clipId, side, raiseAngle, waveAmp) {
    const frames = 40;
    const data = new Float32Array(frames * BASE_FRAME_DIM);
    const upperIdx = side === 'left' ? 7 : 11;
    const lowerIdx = side === 'left' ? 8 : 12;
    for (let f = 0; f < frames; f++) {
      const t = (f / frames) * Math.PI * 2;
      const off = f * BASE_FRAME_DIM;
      data[off + upperIdx * 3 + 2] = raiseAngle;
      data[off + lowerIdx * 3 + 2] = Math.sin(t * 2) * waveAmp;
      data[off + 159 + 1] = 0.92;
    }
    this.registerLocalClip(
      clipId,
      {
        sampleRateHz: SAMPLE_RATE_HZ,
        boneCount: BONE_NAMES_53.length,
        skeletonHash: EXPECTED_SKELETON_HASH,
        frameCount: frames,
        boneMask:
          side === 'left'
            ? ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand']
            : ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'],
      },
      data,
    );
  }

  #synthesizeFallbackPose(seed, frameIdx) {
    const t = frameIdx * 0.1 + seed * 0.3;
    const vec = new Float32Array(BASE_FRAME_DIM);
    vec[1 * 3 + 0] = Math.sin(t) * 0.03;
    vec[159 + 1] = 0.92;
    return decodeFrameVector(vec);
  }
}
