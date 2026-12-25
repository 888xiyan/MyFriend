/**
 * 第 6 层：姿态混合与求解层 — 轻量解析式 Two-Bone Arm IK + 15 指骨握持预设。
 *
 * 严格遵循：
 * - 右手坐标系、Y-up、米制、四元数 [qx, qy, qz, qw]
 * - 使用 REST_LOCAL_OFFSETS 静息骨长（upperArm -> lowerArm -> hand）
 * - 支持 surfaces[].top_y 桌面防穿透钳位
 * - 超出臂展返回 reachable: false（不拉长骨骼）
 */

import { BONE_NAMES_53, REST_LOCAL_OFFSETS } from '../assets/schema.mjs';
import { quatNormalize, rotVecToQuat } from './quat.mjs';

const LEFT_FINGER_BONES = Object.freeze([
  'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
]);

const RIGHT_FINGER_BONES = Object.freeze([
  'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
]);

export function fingerBonesForSide(side) {
  return side === 'left' ? LEFT_FINGER_BONES : RIGHT_FINGER_BONES;
}

export function armAndFingerMaskForSide(side) {
  const arm = side === 'left'
    ? ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand']
    : ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'];
  return [...arm, ...fingerBonesForSide(side)];
}

/** 简化指骨闭合预设（绕 Z 轴弯曲弧度，左右手自动镜像） */
export const GRIP_PRESETS = Object.freeze({
  open: Object.freeze({ thumb: 0.05, index: 0.06, middle: 0.08, ring: 0.1, little: 0.12 }),
  cylinder_medium: Object.freeze({ thumb: 0.55, index: 0.85, middle: 0.92, ring: 0.95, little: 1.0 }),
  pinch: Object.freeze({ thumb: 0.72, index: 0.88, middle: 0.25, ring: 0.28, little: 0.3 }),
});

function boneLen(offset) {
  return Math.hypot(offset[0], offset[1], offset[2]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vecScale(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function vecAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vecLen(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

function vecDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vecNorm(v) {
  const l = vecLen(v);
  if (l < 1e-8) return [1, 0, 0];
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** 构造将单位向量 from 旋转到 to 的最短弧四元数 [qx, qy, qz, qw] */
function quatFromTwoVectors(from, to) {
  const f = vecNorm(from);
  const t = vecNorm(to);
  const d = clamp(vecDot(f, t), -1, 1);
  if (d > 0.99999) return [0, 0, 0, 1];
  if (d < -0.99999) {
    const ortho = Math.abs(f[0]) < 0.9 ? vecCross(f, [1, 0, 0]) : vecCross(f, [0, 1, 0]);
    const axis = vecNorm(ortho);
    return [axis[0], axis[1], axis[2], 0];
  }
  const c = vecCross(f, t);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}

/**
 * 解析式 Two-Bone Arm IK（基于余弦定理）。
 * 返回上臂/前臂局部四元数、reachable 标志与防穿桌钳位后的目标位置。
 */
export function solveTwoBoneArmIK({
  side = 'right',
  shoulderWorldPos = side === 'left' ? [0.164, 1.30, 0] : [-0.164, 1.30, 0],
  targetWorldPos,
  minSurfaceY = null,
  surfaceClearance = 0.025,
} = {}) {
  const l1 = boneLen(side === 'left' ? REST_LOCAL_OFFSETS.leftLowerArm : REST_LOCAL_OFFSETS.rightLowerArm);
  const l2 = boneLen(side === 'left' ? REST_LOCAL_OFFSETS.leftHand : REST_LOCAL_OFFSETS.rightHand);
  const restDir = side === 'left' ? [1, 0, 0] : [-1, 0, 0];

  const clampedTarget = Array.isArray(targetWorldPos) ? [...targetWorldPos] : [...shoulderWorldPos];
  if (Number.isFinite(minSurfaceY)) {
    const floor = minSurfaceY + surfaceClearance;
    if (clampedTarget[1] < floor) clampedTarget[1] = floor;
  }

  const diff = vecSub(clampedTarget, shoulderWorldPos);
  const rawDist = vecLen(diff);
  const minReach = Math.abs(l1 - l2) + 0.01;
  const maxReach = l1 + l2 - 0.005;
  const reachable = rawDist >= minReach && rawDist <= maxReach;
  const d = clamp(rawDist, minReach, maxReach);

  // 余弦定理求上臂偏角 alpha 与肘关节弯折角 bend
  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const cosBeta = clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1);
  const elbowBend = Math.PI - Math.acos(cosBeta);
  const shoulderLift = Math.acos(cosAlpha);

  const dir = vecNorm(diff);
  // 极向量（让肘部略微向下向外自然弯曲）
  const poleHint = vecNorm([side === 'left' ? 0.25 : -0.25, -1.0, -0.2]);
  const sideAxis = vecNorm(vecCross(dir, poleHint));
  const bendDir = vecNorm(vecCross(sideAxis, dir));
  const upperDir = vecNorm(
    vecAdd(vecScale(dir, Math.cos(shoulderLift)), vecScale(bendDir, Math.sin(shoulderLift))),
  );

  const upperQuat = quatFromTwoVectors(restDir, upperDir);
  const bendSign = side === 'left' ? 1 : -1;
  const lowerQuat = rotVecToQuat([0, bendSign * elbowBend, 0]);

  const elbowWorldPos = vecAdd(shoulderWorldPos, vecScale(upperDir, l1));

  return {
    side,
    reachable,
    distance: rawDist,
    maxReach,
    clampedTarget,
    elbowWorldPos,
    upperArmQuat: upperQuat,
    lowerArmQuat: lowerQuat,
    elbowBendRad: elbowBend,
  };
}

/**
 * 为指定手的 15 根指骨生成握持预设旋转字典（可直接合并到 sparse_frames.rotations）。
 * @param {'left'|'right'} side
 * @param {string} [presetName='cylinder_medium']
 * @returns {Record<string, [number, number, number, number]>}
 */
export function buildFingerGripRotations(side = 'right', presetName = 'cylinder_medium') {
  const preset = GRIP_PRESETS[presetName] ?? GRIP_PRESETS.cylinder_medium;
  const sign = side === 'left' ? 1 : -1;
  const bones = fingerBonesForSide(side);
  const out = {};

  for (const name of bones) {
    let angle = preset.middle;
    if (name.includes('Thumb')) angle = preset.thumb;
    else if (name.includes('Index')) angle = preset.index;
    else if (name.includes('Middle')) angle = preset.middle;
    else if (name.includes('Ring')) angle = preset.ring;
    else if (name.includes('Little')) angle = preset.little;

    // 近节弯得稍少，中远节自然收紧
    const scale = name.includes('Metacarpal')
      ? 0.45
      : name.includes('Proximal')
        ? 0.85
        : name.includes('Intermediate')
          ? 0.95
          : 0.7;

    out[name] = rotVecToQuat([0, 0, sign * angle * scale]);
  }
  return out;
}

/** 将握持预设原位写入 53 骨旋转数组 */
export function applyGripPresetToRotations(rotations, side = 'right', presetName = 'cylinder_medium') {
  const map = buildFingerGripRotations(side, presetName);
  for (const [name, q] of Object.entries(map)) {
    const idx = BONE_NAMES_53.indexOf(name);
    if (idx >= 0) rotations[idx] = q;
  }
  return rotations;
}
