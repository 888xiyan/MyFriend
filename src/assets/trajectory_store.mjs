/**
 * 第 5 层：资产与协议层 — 二进制轨迹库（.bin）解析、查表与显式 fallback。
 *
 * 设计对应：
 * - codes.bin: 48 段 × 80 帧 × 178 维（旋转矢量 + 根位移）
 * - idle.bin: 13 段待机循环
 * - trajectories/*.bin: 局部动作片段 + JSON 元数据（起止帧、骨骼掩码、骨架哈希）
 */

import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
import { snapRootToGround } from '../motion/fk.mjs';
import { quatToRotVec, rotVecToQuat } from '../motion/quat.mjs';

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

function bufferToFloat32(buf) {
  const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(copy);
}

/** 从磁盘加载 Float32 二进制轨迹文件 */
export async function loadBinaryFloat32(filePath) {
  const buf = await readFile(filePath);
  return bufferToFloat32(buf);
}

export function loadBinaryFloat32Sync(filePath) {
  return bufferToFloat32(readFileSync(filePath));
}

function readJsonSync(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeSnappedFrame(buf, offset, frameVec) {
  const snapped = snapRootToGround(decodeFrameVector(frameVec));
  for (let i = 0; i < snapped.rotations.length; i++) {
    const rv = quatToRotVec(snapped.rotations[i]);
    buf[offset + i * 3] = rv[0];
    buf[offset + i * 3 + 1] = rv[1];
    buf[offset + i * 3 + 2] = rv[2];
  }
  buf[offset + 159] = snapped.rootPos[0];
  buf[offset + 160] = snapped.rootPos[1];
  buf[offset + 161] = snapped.rootPos[2];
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
    this.baseCodes = null;
    this.idleSegments = [];
    this.localClips = new Map();
    this.assetMode = 'empty';
    this.assetSource = null;
  }

  reset() {
    this.baseCodes = null;
    this.idleSegments = [];
    this.localClips = new Map();
    this.assetMode = 'empty';
    this.assetSource = null;
  }

  async loadBaseCodes(binPath, meta) {
    if (meta) validateAssetMetadata(meta);
    const data = await loadBinaryFloat32(binPath);
    this.#setBaseCodes(data);
  }

  loadBaseCodesSync(binPath, meta) {
    if (meta) validateAssetMetadata(meta);
    this.#setBaseCodes(loadBinaryFloat32Sync(binPath));
  }

  #setBaseCodes(data) {
    const expectedLen = BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM;
    if (data.length !== expectedLen) {
      throw new Error(`codes.bin size mismatch: expected ${expectedLen} floats, got ${data.length}`);
    }
    this.baseCodes = data;
  }

  async loadIdle(binPath, meta) {
    if (meta) validateAssetMetadata(meta);
    const data = await loadBinaryFloat32(binPath);
    this.#setIdle(data, meta);
  }

  loadIdleSync(binPath, meta) {
    if (meta) validateAssetMetadata(meta);
    this.#setIdle(loadBinaryFloat32Sync(binPath), meta);
  }

  #setIdle(data, meta) {
    const entries = Array.isArray(meta?.entries) ? meta.entries : null;
    if (!entries || entries.length !== IDLE_SEGMENT_COUNT) {
      throw new Error(`idle.bin metadata must contain ${IDLE_SEGMENT_COUNT} entries`);
    }
    this.idleSegments = entries.map((entry, id) => {
      const frames = entry.frames;
      const offset = entry.offset ?? 0;
      const slice = data.subarray(offset, offset + frames * BASE_FRAME_DIM);
      if (slice.length !== frames * BASE_FRAME_DIM) {
        throw new Error(`idle segment ${id} size mismatch`);
      }
      return { id, frames, data: slice };
    });
  }

  registerLocalClip(clipId, meta, data) {
    validateAssetMetadata(meta);
    this.localClips.set(clipId, {
      meta,
      data,
      frameCount: meta.frameCount ?? Math.floor(data.length / BASE_FRAME_DIM),
      mask: new Set(meta.boneMask ?? BONE_NAMES_53),
    });
  }

  /**
   * 从 assets/motion 目录同步加载真实资产。
   * 成功返回 true；目录或文件缺失返回 false，由调用方显式 fallback。
   */
  loadFromDirectorySync(assetDir) {
    const manifestPath = resolve(assetDir, 'manifest.json');
    const codesPath = resolve(assetDir, 'codes.bin');
    const idlePath = resolve(assetDir, 'idle.bin');
    const idleMetaPath = resolve(assetDir, 'idle.json');
    if (![manifestPath, codesPath, idlePath, idleMetaPath].every((p) => existsSync(p))) {
      return false;
    }
    try {
      const manifest = readJsonSync(manifestPath);
      validateAssetMetadata(manifest);
      this.loadBaseCodesSync(codesPath, manifest);
      this.loadIdleSync(idlePath, readJsonSync(idleMetaPath));
      const clips = Array.isArray(manifest.clips) ? manifest.clips : [];
      if (clips.length === 0) throw new Error('manifest.clips is empty');
      for (const clip of clips) {
        const binPath = resolve(assetDir, clip.file);
        const metaPath = resolve(assetDir, clip.meta);
        if (!existsSync(binPath) || !existsSync(metaPath)) {
          throw new Error(`missing clip asset: ${clip.id}`);
        }
        this.registerLocalClip(clip.id, readJsonSync(metaPath), loadBinaryFloat32Sync(binPath));
      }
      this.assetMode = 'real';
      this.assetSource = manifest.source ?? assetDir;
      return true;
    } catch (err) {
      this.reset();
      throw err;
    }
  }

  sampleBaseCode(codeId, frameIdx) {
    const c = Math.max(0, Math.min(BASE_CODE_COUNT - 1, codeId | 0));
    const f = ((frameIdx | 0) % BASE_FRAMES_PER_CODE + BASE_FRAMES_PER_CODE) % BASE_FRAMES_PER_CODE;
    if (!this.baseCodes) {
      return this.#synthesizeFallbackPose(c, f);
    }
    const offset = (c * BASE_FRAMES_PER_CODE + f) * BASE_FRAME_DIM;
    return decodeFrameVector(this.baseCodes.subarray(offset, offset + BASE_FRAME_DIM));
  }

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

  /** 缺资产时的显式 fallback：合成轨迹，调用方必须先打告警并标记 assetMode=fallback */
  initSyntheticDefaults() {
    const total = BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM;
    this.baseCodes = new Float32Array(total);
    for (let c = 0; c < BASE_CODE_COUNT; c++) {
      const phaseSeed = (c * 0.73) % (Math.PI * 2);
      for (let f = 0; f < BASE_FRAMES_PER_CODE; f++) {
        const t = (f / BASE_FRAMES_PER_CODE) * Math.PI * 2;
        const off = (c * BASE_FRAMES_PER_CODE + f) * BASE_FRAME_DIM;
        this.baseCodes[off + 1 * 3 + 0] = Math.sin(t + phaseSeed) * 0.04;
        this.baseCodes[off + 2 * 3 + 2] = Math.cos(t + phaseSeed) * 0.03;
        this.baseCodes[off + 5 * 3 + 1] = Math.sin(t * 0.5 + phaseSeed) * 0.06;
        this.baseCodes[off + 159 + 1] = 0.92 + Math.sin(t * 2) * 0.008;
        writeSnappedFrame(this.baseCodes, off, this.baseCodes.subarray(off, off + BASE_FRAME_DIM));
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
        writeSnappedFrame(data, off, data.subarray(off, off + BASE_FRAME_DIM));
      }
      return { id: s, frames, data };
    });

    this.#registerSyntheticArmClip('left-向上举过头部', 'left', 1.9, 0.25);
    this.#registerSyntheticArmClip('right-向上举过头部', 'right', -1.9, 0.25);
    this.#registerSyntheticArmClip('left-挥手', 'left', 1.4, 0.55);
    this.#registerSyntheticArmClip('right-挥手', 'right', -1.4, 0.55);
    this.assetMode = 'fallback';
    this.assetSource = 'synthetic';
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
      writeSnappedFrame(data, off, data.subarray(off, off + BASE_FRAME_DIM));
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
    return snapRootToGround(decodeFrameVector(vec));
  }
}
