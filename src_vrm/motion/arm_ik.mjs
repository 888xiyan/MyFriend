/**
 * 第 6 层：姿态混合与求解层 — 解析式 Two-Bone Arm IK + 演员资产 ik/profile.json + 跳跃接球残差。
 *
 * Phase 5 升级要点：
 * - 支持从演员包加载 ik/profile.json（自定义臂长、防穿桌余量、最大跳跃高度、握持预设）
 * - 支持与 .bin + MLP 底座姿态平滑叠加（不再二选一绕开 MLP）
 * - 提供 computeJumpCatchResidual() 用于剧场“落下气球”等泛化交互
 * - 严格遵守右手坐标系、Y-up、米制、四元数 [qx, qy, qz, qw]
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BONE_NAMES_53, REST_LOCAL_OFFSETS } from '../assets/schema.mjs';
import { quatNormalize, quatSlerp, rotVecToQuat } from './quat.mjs';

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

/** 内置指骨闭合预设（绕 Z 轴弯曲弧度，左右手自动镜像） */
export const GRIP_PRESETS = Object.freeze({
  open: Object.freeze({ thumb: 0.05, index: 0.06, middle: 0.08, ring: 0.1, little: 0.12 }),
  cylinder_medium: Object.freeze({ thumb: 0.55, index: 0.85, middle: 0.92, ring: 0.95, little: 1.0 }),
  cylinder: Object.freeze({ thumb: 0.55, index: 0.85, middle: 0.92, ring: 0.95, little: 1.0 }),
  pinch: Object.freeze({ thumb: 0.72, index: 0.88, middle: 0.25, ring: 0.28, little: 0.3 }),
  power: Object.freeze({ thumb: 0.65, index: 0.95, middle: 1.0, ring: 1.05, little: 1.05 }),
  ball: Object.freeze({ thumb: 0.45, index: 0.6, middle: 0.68, ring: 0.7, little: 0.72 }),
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
 * 加载演员资产 ik/profile.json；缺失时回退到 REST_LOCAL_OFFSETS 默认参数。
 */
export function loadActorIKProfile(actorDirOrProfilePath) {
  const fallback = {
    source: 'builtin-default',
    arm_lengths: {
      upper: boneLen(REST_LOCAL_OFFSETS.rightLowerArm),
      lower: boneLen(REST_LOCAL_OFFSETS.rightHand),
    },
    surface_clearance_m: 0.025,
    max_jump_height_m: 0.35,
    grip_presets: GRIP_PRESETS,
  };
  if (!actorDirOrProfilePath) return fallback;

  const candidate = actorDirOrProfilePath.endsWith('.json')
    ? actorDirOrProfilePath
    : resolve(actorDirOrProfilePath, 'ik/profile.json');
  if (!existsSync(candidate)) return fallback;

  const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
  return {
    source: candidate,
    actor_id: parsed.actor_id ?? null,
    version: parsed.version ?? null,
    arm_lengths: {
      upper: Number.isFinite(parsed.arm_lengths?.upper) && parsed.arm_lengths.upper > 0.05
        ? parsed.arm_lengths.upper
        : fallback.arm_lengths.upper,
      lower: Number.isFinite(parsed.arm_lengths?.lower) && parsed.arm_lengths.lower > 0.05
        ? parsed.arm_lengths.lower
        : fallback.arm_lengths.lower,
    },
    surface_clearance_m: Number.isFinite(parsed.surface_clearance_m)
      ? Math.max(0, parsed.surface_clearance_m)
      : fallback.surface_clearance_m,
    max_jump_height_m: Number.isFinite(parsed.max_jump_height_m)
      ? clamp(parsed.max_jump_height_m, 0.05, 0.8)
      : fallback.max_jump_height_m,
    grip_presets: {
      ...GRIP_PRESETS,
      ...(parsed.grip_presets && typeof parsed.grip_presets === 'object' ? parsed.grip_presets : {}),
    },
  };
}

/**
 * 解析式 Two-Bone Arm IK（基于余弦定理），支持自定义演员 ikProfile。
 */
export function solveTwoBoneArmIK({
  side = 'right',
  shoulderWorldPos = side === 'left' ? [0.164, 1.30, 0] : [-0.164, 1.30, 0],
  targetWorldPos,
  minSurfaceY = null,
  surfaceClearance = null,
  ikProfile = null,
} = {}) {
  const l1 = ikProfile?.arm_lengths?.upper ?? boneLen(side === 'left' ? REST_LOCAL_OFFSETS.leftLowerArm : REST_LOCAL_OFFSETS.rightLowerArm);
  const l2 = ikProfile?.arm_lengths?.lower ?? boneLen(side === 'left' ? REST_LOCAL_OFFSETS.leftHand : REST_LOCAL_OFFSETS.rightHand);
  const clearance = Number.isFinite(surfaceClearance)
    ? surfaceClearance
    : (ikProfile?.surface_clearance_m ?? 0.025);
  const restDir = side === 'left' ? [1, 0, 0] : [-1, 0, 0];

  const clampedTarget = Array.isArray(targetWorldPos) ? [...targetWorldPos] : [...shoulderWorldPos];
  if (Number.isFinite(minSurfaceY)) {
    const floor = minSurfaceY + clearance;
    if (clampedTarget[1] < floor) clampedTarget[1] = floor;
  }

  const diff = vecSub(clampedTarget, shoulderWorldPos);
  const rawDist = vecLen(diff);
  const minReach = Math.abs(l1 - l2) + 0.01;
  const maxReach = l1 + l2 - 0.005;
  const reachable = rawDist >= minReach && rawDist <= maxReach;
  const d = clamp(rawDist, minReach, maxReach);

  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const cosBeta = clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1);
  const elbowBend = Math.PI - Math.acos(cosBeta);
  const shoulderLift = Math.acos(cosAlpha);

  const dir = vecNorm(diff);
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
 * 轻量跳跃接球残差（含起跳蓄力下蹲 → 抛物线腾空 → 落地缓冲）。
 * 输出可直接叠加到 .bin + MLP 底座姿态上的根位移偏移与躯干/腿部倾角。
 */
export function computeJumpCatchResidual({
  tNorm = 0,
  targetHeight = 0.28,
  ikProfile = null,
} = {}) {
  const t = clamp(tNorm, 0, 1);
  const maxJump = ikProfile?.max_jump_height_m ?? 0.35;
  const peak = clamp(targetHeight, 0.05, maxJump);

  let rootYDelta = 0;
  let kneeBend = 0;
  let spinePitch = 0;
  let phase = 'idle';

  if (t < 0.22) {
    // 起跳蓄力下蹲
    phase = 'crouch';
    const u = Math.sin((t / 0.22) * Math.PI);
    rootYDelta = -0.06 * u;
    kneeBend = 0.35 * u;
    spinePitch = 0.14 * u;
  } else if (t < 0.78) {
    // 抛物线腾空
    phase = 'airborne';
    const u = (t - 0.22) / 0.56;
    const arc = 4 * u * (1 - u);
    rootYDelta = peak * arc;
    kneeBend = 0.08 * (1 - arc);
    spinePitch = -0.1 * arc;
  } else {
    // 落地缓冲回稳
    phase = 'land';
    const u = Math.sin(((t - 0.78) / 0.22) * Math.PI);
    rootYDelta = -0.05 * u;
    kneeBend = 0.3 * u;
    spinePitch = 0.1 * u;
  }

  return {
    phase,
    rootYDelta,
    kneeBendRad: kneeBend,
    spinePitchRad: spinePitch,
    spineQuat: rotVecToQuat([spinePitch, 0, 0]),
    kneeQuat: rotVecToQuat([kneeBend, 0, 0]),
  };
}

/**
 * 将 IK 目标骨骼四元数以权重 weight 平滑叠加到 .bin + MLP 底座姿态上。
 */
export function blendArmIKResidual(basePose, ikResult, weight = 0.85) {
  const w = clamp(weight, 0, 1);
  if (!basePose || !ikResult || w <= 1e-6) return basePose;

  const upperIdx = BONE_NAMES_53.indexOf(ikResult.side === 'left' ? 'leftUpperArm' : 'rightUpperArm');
  const lowerIdx = BONE_NAMES_53.indexOf(ikResult.side === 'left' ? 'leftLowerArm' : 'rightLowerArm');
  const rotations = basePose.rotations.map((q) => [...q]);

  if (upperIdx >= 0) {
    rotations[upperIdx] = quatSlerp(rotations[upperIdx], ikResult.upperArmQuat, w);
  }
  if (lowerIdx >= 0) {
    rotations[lowerIdx] = quatSlerp(rotations[lowerIdx], ikResult.lowerArmQuat, w);
  }

  return {
    rootPos: [...basePose.rootPos],
    rotations,
  };
}

/**
 * 为指定手的 15 根指骨生成握持预设旋转字典（支持 ikProfile 覆盖预设）。
 */
export function buildFingerGripRotations(side = 'right', presetName = 'cylinder_medium', { ikProfile = null } = {}) {
  const presets = ikProfile?.grip_presets ?? GRIP_PRESETS;
  const preset = presets[presetName] ?? GRIP_PRESETS[presetName] ?? GRIP_PRESETS.cylinder_medium;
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

export function applyGripPresetToRotations(rotations, side = 'right', presetName = 'cylinder_medium', { ikProfile = null } = {}) {
  const map = buildFingerGripRotations(side, presetName, { ikProfile });
  for (const [name, q] of Object.entries(map)) {
    const idx = BONE_NAMES_53.indexOf(name);
    if (idx >= 0) rotations[idx] = q;
  }
  return rotations;
}
