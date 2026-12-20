/**
 * 将外部 20Hz 轨迹转换到 MyFriend 53 骨 / 178 维协议。
 *
 * 支持：
 * - MyFriend 自有 manifest 目录（校验后原样复制语义）
 * - 本地 HAST-SEC v0.1 参考库（骨骼重定向；该参考库为非商业许可，转换结果仅供本地研究）
 *
 * 用法：
 *   node src/convert_assets.mjs
 *   HAST_SEC_ROOT=./HAST-SEC/v0.1 node src/convert_assets.mjs --from-hast
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const HAST_ROOT = resolve(ROOT, process.env.HAST_SEC_ROOT ?? 'HAST-SEC/v0.1');

const HAST_BONES = [
  'hips', 'spine', 'chest', 'neck', 'head', 'leftEye', 'rightEye',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
];

function loadF32(path) {
  const buf = readFileSync(path);
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function writeF32(path, data) {
  writeFileSync(path, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
}

function remapRotVecFrame(srcRot, srcBones, srcStride) {
  const pose = {
    rootPos: [0, 0.92, 0],
    rotations: BONE_NAMES_53.map(() => [0, 0, 0, 1]),
  };
  for (let i = 0; i < BONE_NAMES_53.length; i++) {
    const srcIdx = srcBones.indexOf(BONE_NAMES_53[i]);
    if (srcIdx < 0) continue;
    if (srcStride === 3) {
      pose.rotations[i] = rotVecToQuat([
        srcRot[srcIdx * 3] ?? 0,
        srcRot[srcIdx * 3 + 1] ?? 0,
        srcRot[srcIdx * 3 + 2] ?? 0,
      ]);
    } else {
      pose.rotations[i] = [
        srcRot[srcIdx * 4] ?? 0,
        srcRot[srcIdx * 4 + 1] ?? 0,
        srcRot[srcIdx * 4 + 2] ?? 0,
        srcRot[srcIdx * 4 + 3] ?? 1,
      ];
    }
  }
  const snapped = snapRootToGround(pose);
  const out = new Float32Array(BASE_FRAME_DIM);
  for (let i = 0; i < snapped.rotations.length; i++) {
    const rv = quatToRotVec(snapped.rotations[i]);
    out[i * 3] = rv[0];
    out[i * 3 + 1] = rv[1];
    out[i * 3 + 2] = rv[2];
  }
  out[159] = snapped.rootPos[0];
  out[160] = snapped.rootPos[1];
  out[161] = snapped.rootPos[2];
  return out;
}

function convertHast() {
  const codesPath = resolve(HAST_ROOT, 'models/body/codes.bin');
  const idlePath = resolve(HAST_ROOT, 'models/control/idle.bin');
  const idleMetaPath = resolve(HAST_ROOT, 'models/control/idle.json');
  if (![codesPath, idlePath, idleMetaPath].every(existsSync)) {
    throw new Error(`HAST-SEC assets not found under ${HAST_ROOT}`);
  }

  mkdirSync(resolve(OUT, 'trajectories'), { recursive: true });
  const codesSrc = loadF32(codesPath);
  const codesOut = new Float32Array(BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM);
  for (let i = 0; i < BASE_CODE_COUNT * BASE_FRAMES_PER_CODE; i++) {
    const src = codesSrc.subarray(i * 178, i * 178 + 159);
    codesOut.set(remapRotVecFrame(src, HAST_BONES, 3), i * BASE_FRAME_DIM);
  }
  writeF32(resolve(OUT, 'codes.bin'), codesOut);

  const idleSrc = loadF32(idlePath);
  const idleMeta = JSON.parse(readFileSync(idleMetaPath, 'utf8'));
  const idleOut = [];
  const entries = [];
  let offset = 0;
  for (let s = 0; s < IDLE_SEGMENT_COUNT; s++) {
    const entry = idleMeta.entries[s];
    const frames = Math.min(60, entry.frames);
    entries.push({ id: s, offset, frames });
    for (let f = 0; f < frames; f++) {
      const srcOff = (entry.offset + f) * 212;
      idleOut.push(...remapRotVecFrame(idleSrc.subarray(srcOff, srcOff + 212), HAST_BONES, 4));
    }
    offset += frames * BASE_FRAME_DIM;
  }
  writeF32(resolve(OUT, 'idle.bin'), Float32Array.from(idleOut));
  writeFileSync(resolve(OUT, 'idle.json'), `${JSON.stringify({
    sampleRateHz: SAMPLE_RATE_HZ,
    boneCount: 53,
    skeletonHash: EXPECTED_SKELETON_HASH,
    source: 'hast-sec-retarget-local',
    license: 'HAST-SEC-NC-local-only',
    entries,
  }, null, 2)}\n`);

  const skillMap = [
    { id: 'left-向上举过头部', file: 'class-16.json', side: 'left' },
    { id: 'right-向上举过头部', file: 'class-18.json', side: 'right' },
    { id: 'left-挥手', file: 'class-17.json', side: 'left' },
    { id: 'right-挥手', file: 'class-19.json', side: 'right' },
  ];
  const clips = [];
  for (const skill of skillMap) {
    const spec = JSON.parse(readFileSync(resolve(HAST_ROOT, 'models/skills', skill.file), 'utf8'));
    const best = spec.skills[0];
    const traj = loadF32(resolve(HAST_ROOT, 'models/trajectories', `${best.source}.bin`));
    const stride = 159;
    const frames = [];
    for (let f = best.start; f < best.end; f++) {
      frames.push(...remapRotVecFrame(traj.subarray(f * stride, f * stride + stride), HAST_BONES, 3));
    }
    const frameCount = best.end - best.start;
    const stem = skill.id.replaceAll('/', '-');
    writeF32(resolve(OUT, `trajectories/${stem}.bin`), Float32Array.from(frames));
    const meta = {
      sampleRateHz: SAMPLE_RATE_HZ,
      boneCount: 53,
      skeletonHash: EXPECTED_SKELETON_HASH,
      clipId: skill.id,
      frameCount,
      startFrame: 0,
      endFrame: frameCount - 1,
      boneMask: skill.side === 'left'
        ? ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand']
        : ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'],
      source: 'hast-sec-retarget-local',
    };
    writeFileSync(resolve(OUT, `trajectories/${stem}.json`), `${JSON.stringify(meta, null, 2)}\n`);
    clips.push({ id: skill.id, file: `trajectories/${stem}.bin`, meta: `trajectories/${stem}.json` });
  }

  writeFileSync(resolve(OUT, 'manifest.json'), `${JSON.stringify({
    sampleRateHz: SAMPLE_RATE_HZ,
    boneCount: 53,
    skeletonHash: EXPECTED_SKELETON_HASH,
    frameDim: BASE_FRAME_DIM,
    source: 'hast-sec-retarget-local',
    license: 'HAST-SEC non-commercial; local conversion only',
    clips,
  }, null, 2)}\n`);
  console.log(`converted local HAST-SEC assets into ${OUT}`);
}

if (process.argv.includes('--from-hast')) {
  convertHast();
} else {
  console.log('default authored assets: node src/build_motion_assets.mjs');
  console.log('optional local HAST-SEC retarget: node src/convert_assets.mjs --from-hast');
}
