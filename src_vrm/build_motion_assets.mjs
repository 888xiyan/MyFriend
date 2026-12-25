/**
 * 生成 MyFriend 自有 20Hz / 53 骨 / 178 维动作资产。
 * 用法：node src/build_motion_assets.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASE_CODE_COUNT,
  BASE_FRAME_DIM,
  BASE_FRAMES_PER_CODE,
  BONE_NAMES_53,
  EXPECTED_SKELETON_HASH,
  IDLE_SEGMENT_COUNT,
  SAMPLE_RATE_HZ,
} from './assets/schema.mjs';
import { snapRootToGround } from './motion/fk.mjs';
import { quatToRotVec, rotVecToQuat } from './motion/quat.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'assets/motion');
const BONE_INDEX = Object.fromEntries(BONE_NAMES_53.map((n, i) => [n, i]));

function identityPose() {
  return {
    rootPos: [0, 0.92, 0],
    rotations: BONE_NAMES_53.map(() => [0, 0, 0, 1]),
  };
}

function setRot(pose, name, rotVec) {
  pose.rotations[BONE_INDEX[name]] = rotVecToQuat(rotVec);
}

function poseToFrame(pose) {
  const snapped = snapRootToGround(pose);
  const vec = new Float32Array(BASE_FRAME_DIM);
  for (let i = 0; i < snapped.rotations.length; i++) {
    const rv = quatToRotVec(snapped.rotations[i]);
    vec[i * 3] = rv[0];
    vec[i * 3 + 1] = rv[1];
    vec[i * 3 + 2] = rv[2];
  }
  vec[159] = snapped.rootPos[0];
  vec[160] = snapped.rootPos[1];
  vec[161] = snapped.rootPos[2];
  return vec;
}

function standingPose({ t = 0, code = 0, idle = 0, energy = 1 } = {}) {
  const pose = identityPose();
  const phase = t * Math.PI * 2 + code * 0.37 + idle * 0.51;
  const breath = Math.sin(phase) * 0.035 * energy;
  const sway = Math.sin(phase * 0.5) * 0.04 * energy;
  const look = Math.sin(phase * 0.35 + idle) * 0.08 * energy;
  const shift = Math.sin(phase * 0.5) * 0.03 * energy;

  setRot(pose, 'hips', [0.01 * energy, sway * 0.4, shift]);
  setRot(pose, 'spine', [breath, sway * 0.3, shift * 0.4]);
  setRot(pose, 'chest', [breath * 0.6, sway * 0.2, -shift * 0.3]);
  setRot(pose, 'upperChest', [breath * 0.3, 0, 0]);
  setRot(pose, 'neck', [0.02, look * 0.4, 0]);
  setRot(pose, 'head', [0.01, look, sway * 0.2]);
  setRot(pose, 'leftUpperArm', [0.08, 0.04, 0.18 + Math.sin(phase) * 0.03]);
  setRot(pose, 'rightUpperArm', [0.08, -0.04, -0.18 - Math.sin(phase) * 0.03]);
  setRot(pose, 'leftLowerArm', [0.12, 0, 0.08]);
  setRot(pose, 'rightLowerArm', [0.12, 0, -0.08]);
  setRot(pose, 'leftUpperLeg', [0.04 + shift, 0, 0.02]);
  setRot(pose, 'rightUpperLeg', [0.04 - shift, 0, -0.02]);
  setRot(pose, 'leftLowerLeg', [0.08, 0, 0]);
  setRot(pose, 'rightLowerLeg', [0.08, 0, 0]);
  pose.rootPos = [shift * 0.15, 0.92, 0];
  return pose;
}

function writeFloat32(filePath, data) {
  writeFileSync(filePath, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
}

function writeJson(filePath, obj) {
  writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`);
}

function baseMeta(extra = {}) {
  return {
    sampleRateHz: SAMPLE_RATE_HZ,
    boneCount: BONE_NAMES_53.length,
    skeletonHash: EXPECTED_SKELETON_HASH,
    frameDim: BASE_FRAME_DIM,
    ...extra,
  };
}

function buildCodes() {
  const data = new Float32Array(BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM);
  for (let c = 0; c < BASE_CODE_COUNT; c++) {
    const energy = 0.7 + (c % 6) * 0.08;
    for (let f = 0; f < BASE_FRAMES_PER_CODE; f++) {
      const frame = poseToFrame(standingPose({ t: f / BASE_FRAMES_PER_CODE, code: c, energy }));
      data.set(frame, (c * BASE_FRAMES_PER_CODE + f) * BASE_FRAME_DIM);
    }
  }
  return data;
}

function buildIdle() {
  const framesPer = 60;
  const data = new Float32Array(IDLE_SEGMENT_COUNT * framesPer * BASE_FRAME_DIM);
  const entries = [];
  for (let s = 0; s < IDLE_SEGMENT_COUNT; s++) {
    const offset = s * framesPer * BASE_FRAME_DIM;
    entries.push({ id: s, offset, frames: framesPer });
    for (let f = 0; f < framesPer; f++) {
      const frame = poseToFrame(standingPose({ t: f / framesPer, idle: s, energy: 0.45 + s * 0.03 }));
      data.set(frame, offset + f * BASE_FRAME_DIM);
    }
  }
  return { data, entries, framesPer };
}

function armMask(side) {
  return side === 'left'
    ? ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand']
    : ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'];
}

function buildRaise(side) {
  const frames = 48;
  const data = new Float32Array(frames * BASE_FRAME_DIM);
  const sign = side === 'left' ? 1 : -1;
  for (let f = 0; f < frames; f++) {
    const u = f / (frames - 1);
    const ease = u * u * (3 - 2 * u);
    const pose = standingPose({ t: u, energy: 0.4 });
    setRot(pose, `${side}Shoulder`, [0, 0, sign * 0.15 * ease]);
    setRot(pose, `${side}UpperArm`, [0.1, 0, sign * (0.2 + 1.55 * ease)]);
    setRot(pose, `${side}LowerArm`, [0.15 * (1 - ease), 0, sign * 0.1]);
    data.set(poseToFrame(pose), f * BASE_FRAME_DIM);
  }
  return data;
}

function buildWave(side) {
  const frames = 40;
  const data = new Float32Array(frames * BASE_FRAME_DIM);
  const sign = side === 'left' ? 1 : -1;
  for (let f = 0; f < frames; f++) {
    const t = (f / frames) * Math.PI * 2;
    const pose = standingPose({ t: f / frames, energy: 0.4 });
    setRot(pose, `${side}Shoulder`, [0, 0, sign * 0.12]);
    setRot(pose, `${side}UpperArm`, [0.15, sign * 0.2, sign * 1.15]);
    setRot(pose, `${side}LowerArm`, [0.2, Math.sin(t * 2) * 0.55, sign * 0.25]);
    setRot(pose, `${side}Hand`, [0, Math.sin(t * 2) * 0.25, 0]);
    data.set(poseToFrame(pose), f * BASE_FRAME_DIM);
  }
  return data;
}

function main() {
  mkdirSync(resolve(OUT, 'trajectories'), { recursive: true });
  writeFloat32(resolve(OUT, 'codes.bin'), buildCodes());
  const idle = buildIdle();
  writeFloat32(resolve(OUT, 'idle.bin'), idle.data);
  writeJson(resolve(OUT, 'idle.json'), baseMeta({
    source: 'myfriend-authored',
    entries: idle.entries,
  }));

  const clips = [
    { id: 'left-向上举过头部', file: 'trajectories/left-raise.bin', meta: 'trajectories/left-raise.json', data: buildRaise('left'), frames: 48, side: 'left' },
    { id: 'right-向上举过头部', file: 'trajectories/right-raise.bin', meta: 'trajectories/right-raise.json', data: buildRaise('right'), frames: 48, side: 'right' },
    { id: 'left-挥手', file: 'trajectories/left-wave.bin', meta: 'trajectories/left-wave.json', data: buildWave('left'), frames: 40, side: 'left' },
    { id: 'right-挥手', file: 'trajectories/right-wave.bin', meta: 'trajectories/right-wave.json', data: buildWave('right'), frames: 40, side: 'right' },
  ];
  for (const clip of clips) {
    writeFloat32(resolve(OUT, clip.file), clip.data);
    writeJson(resolve(OUT, clip.meta), baseMeta({
      clipId: clip.id,
      frameCount: clip.frames,
      startFrame: 0,
      endFrame: clip.frames - 1,
      boneMask: armMask(clip.side),
      source: 'myfriend-authored',
    }));
  }

  writeJson(resolve(OUT, 'manifest.json'), baseMeta({
    source: 'myfriend-authored',
    codes: { file: 'codes.bin', codes: BASE_CODE_COUNT, frames: BASE_FRAMES_PER_CODE },
    idle: { file: 'idle.bin', meta: 'idle.json', segments: IDLE_SEGMENT_COUNT },
    clips: clips.map(({ id, file, meta }) => ({ id, file, meta })),
  }));
  writeJson(resolve(OUT, 'codes.json'), baseMeta({
    source: 'myfriend-authored',
    codes: BASE_CODE_COUNT,
    frames: BASE_FRAMES_PER_CODE,
  }));

  console.log(`wrote motion assets to ${OUT}`);
}

main();
