/**
 * 第 5 层：资产与协议层 — 统一协议常量、53 骨顺序、情绪枚举与骨架哈希校验。
 *
 * 所有上层模块（决策、混合、求解、网关、渲染）都通过本模块对齐
 * 采样率、骨骼索引、情绪通道和动作键格式，避免硬编码错位。
 */

import { createHash } from 'node:crypto';

/** 统一动作采样率与帧步长 */
export const SAMPLE_RATE_HZ = 20;
export const FRAME_DT = 1 / SAMPLE_RATE_HZ;

/** 底座原型与待机片段规格 */
export const BASE_CODE_COUNT = 48;
export const BASE_FRAMES_PER_CODE = 80;
export const BASE_FRAME_DIM = 178; // 53*3 旋转矢量(159) + 根位移/辅助通道(19) -> 语义对齐文档规格
export const IDLE_SEGMENT_COUNT = 13;

/** 13 种面部情绪枚举（Slot 1 与 VRM 表情通道共用） */
export const EXPRESSION_ENUM = Object.freeze([
  'neutral',
  'happy',
  'excited',
  'gentle',
  'shy',
  'surprised',
  'confused',
  'thinking',
  'sad',
  'worried',
  'annoyed',
  'sleepy',
  'proud',
]);

/** 13 种情绪到常见 VRM ExpressionManager 权重的映射表 */
export const EXPRESSION_TO_VRM = Object.freeze({
  neutral: { neutral: 1.0 },
  happy: { happy: 0.9 },
  excited: { happy: 1.0, surprised: 0.25 },
  gentle: { happy: 0.55, relaxed: 0.45 },
  shy: { happy: 0.35, relaxed: 0.3, blink: 0.15 },
  surprised: { surprised: 0.95 },
  confused: { sad: 0.2, surprised: 0.3 },
  thinking: { neutral: 0.6, relaxed: 0.3 },
  sad: { sad: 0.85 },
  worried: { sad: 0.6, surprised: 0.2 },
  annoyed: { angry: 0.75 },
  sleepy: { relaxed: 0.7, blink: 0.6 },
  proud: { happy: 0.65, angry: 0.15 },
});

/** 闲聊手势开关枚举（Slot 1 输出） */
export const GESTURE_ENUM = Object.freeze(['none', 'left_wave', 'right_wave']);

/** Slot 0 操作枚举 */
export const OPERATION_ENUM = Object.freeze(['command', 'release', 'chat', 'unsupported']);

/** 53 根标准人形骨骼顺序（VRM Humanoid 对齐） */
export const BONE_NAMES_53 = Object.freeze([
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
  // 左手 15 根指骨
  'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  // 右手 15 根指骨
  'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
  // 眼部辅助骨
  'leftEye',
]);

/** 21 个主干关节索引（供局部技能选择器提取 126 维姿态+角速度特征） */
export const CORE_BONE_INDICES_21 = Object.freeze([
  0, 1, 2, 3, 4, 5,       // hips -> head
  6, 7, 8, 9,             // left arm
  10, 11, 12, 13,         // right arm
  14, 15, 16,             // left leg
  18, 19, 20,             // right leg
  17,                     // left toes / balance anchor
]);

/** 躯干与手臂分组（用于临界阻尼平滑器的差异化频率） */
export const TORSO_BONES = Object.freeze([
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
]);

export const ARM_BONES = Object.freeze([
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
]);

/** 计算骨架顺序哈希，用于加载 .bin / 元数据时的骨架一致性硬校验 */
export function computeSkeletonHash(boneNames = BONE_NAMES_53) {
  return createHash('sha256').update(boneNames.join(',')).digest('hex').slice(0, 16);
}

export const EXPECTED_SKELETON_HASH = computeSkeletonHash(BONE_NAMES_53);

/** 地面高度（米）。FK 脚底接触以此为基准。 */
export const GROUND_Y = 0;

/**
 * 静息骨长：子骨相对父骨的局部平移（米），T-pose / VRM 归一化骨架。
 * 用于 hips → upperLeg → lowerLeg → foot → toes 前向运动学。
 */
export const REST_LOCAL_OFFSETS = Object.freeze({
  hips: [0, 0, 0],
  spine: [0, 0.098, 0],
  chest: [0, 0.112, 0],
  upperChest: [0, 0.108, 0],
  neck: [0, 0.078, 0],
  head: [0, 0.092, 0],
  leftShoulder: [0.046, 0.062, 0],
  leftUpperArm: [0.118, 0, 0],
  leftLowerArm: [0.248, 0, 0],
  leftHand: [0.222, 0, 0],
  rightShoulder: [-0.046, 0.062, 0],
  rightUpperArm: [-0.118, 0, 0],
  rightLowerArm: [-0.248, 0, 0],
  rightHand: [-0.222, 0, 0],
  leftUpperLeg: [0.088, -0.052, 0],
  leftLowerLeg: [0, -0.398, 0],
  leftFoot: [0, -0.392, 0.018],
  leftToes: [0, -0.028, 0.118],
  rightUpperLeg: [-0.088, -0.052, 0],
  rightLowerLeg: [0, -0.398, 0],
  rightFoot: [0, -0.392, 0.018],
  rightToes: [0, -0.028, 0.118],
  leftThumbMetacarpal: [0.028, -0.012, 0.018],
  leftThumbProximal: [0.032, -0.008, 0.012],
  leftThumbDistal: [0.026, -0.004, 0.008],
  leftIndexProximal: [0.078, 0, 0.012],
  leftIndexIntermediate: [0.036, 0, 0],
  leftIndexDistal: [0.024, 0, 0],
  leftMiddleProximal: [0.082, 0, 0],
  leftMiddleIntermediate: [0.040, 0, 0],
  leftMiddleDistal: [0.026, 0, 0],
  leftRingProximal: [0.076, 0, -0.010],
  leftRingIntermediate: [0.036, 0, 0],
  leftRingDistal: [0.024, 0, 0],
  leftLittleProximal: [0.066, 0, -0.020],
  leftLittleIntermediate: [0.028, 0, 0],
  leftLittleDistal: [0.020, 0, 0],
  rightThumbMetacarpal: [-0.028, -0.012, 0.018],
  rightThumbProximal: [-0.032, -0.008, 0.012],
  rightThumbDistal: [-0.026, -0.004, 0.008],
  rightIndexProximal: [-0.078, 0, 0.012],
  rightIndexIntermediate: [-0.036, 0, 0],
  rightIndexDistal: [-0.024, 0, 0],
  rightMiddleProximal: [-0.082, 0, 0],
  rightMiddleIntermediate: [-0.040, 0, 0],
  rightMiddleDistal: [-0.026, 0, 0],
  rightRingProximal: [-0.076, 0, -0.010],
  rightRingIntermediate: [-0.036, 0, 0],
  rightRingDistal: [-0.024, 0, 0],
  rightLittleProximal: [-0.066, 0, -0.020],
  rightLittleIntermediate: [-0.028, 0, 0],
  rightLittleDistal: [-0.020, 0, 0],
  leftEye: [0.032, 0.028, 0.072],
});

/** 父骨索引；hips 为 -1 */
export const BONE_PARENT_INDEX = Object.freeze(
  BONE_NAMES_53.map((name) => {
    const parent = {
      hips: null,
      spine: 'hips',
      chest: 'spine',
      upperChest: 'chest',
      neck: 'upperChest',
      head: 'neck',
      leftShoulder: 'upperChest',
      leftUpperArm: 'leftShoulder',
      leftLowerArm: 'leftUpperArm',
      leftHand: 'leftLowerArm',
      rightShoulder: 'upperChest',
      rightUpperArm: 'rightShoulder',
      rightLowerArm: 'rightUpperArm',
      rightHand: 'rightLowerArm',
      leftUpperLeg: 'hips',
      leftLowerLeg: 'leftUpperLeg',
      leftFoot: 'leftLowerLeg',
      leftToes: 'leftFoot',
      rightUpperLeg: 'hips',
      rightLowerLeg: 'rightUpperLeg',
      rightFoot: 'rightLowerLeg',
      rightToes: 'rightFoot',
      leftThumbMetacarpal: 'leftHand',
      leftThumbProximal: 'leftThumbMetacarpal',
      leftThumbDistal: 'leftThumbProximal',
      leftIndexProximal: 'leftHand',
      leftIndexIntermediate: 'leftIndexProximal',
      leftIndexDistal: 'leftIndexIntermediate',
      leftMiddleProximal: 'leftHand',
      leftMiddleIntermediate: 'leftMiddleProximal',
      leftMiddleDistal: 'leftMiddleIntermediate',
      leftRingProximal: 'leftHand',
      leftRingIntermediate: 'leftRingProximal',
      leftRingDistal: 'leftRingIntermediate',
      leftLittleProximal: 'leftHand',
      leftLittleIntermediate: 'leftLittleProximal',
      leftLittleDistal: 'leftLittleIntermediate',
      rightThumbMetacarpal: 'rightHand',
      rightThumbProximal: 'rightThumbMetacarpal',
      rightThumbDistal: 'rightThumbProximal',
      rightIndexProximal: 'rightHand',
      rightIndexIntermediate: 'rightIndexProximal',
      rightIndexDistal: 'rightIndexIntermediate',
      rightMiddleProximal: 'rightHand',
      rightMiddleIntermediate: 'rightMiddleProximal',
      rightMiddleDistal: 'rightMiddleIntermediate',
      rightRingProximal: 'rightHand',
      rightRingIntermediate: 'rightRingProximal',
      rightRingDistal: 'rightRingIntermediate',
      rightLittleProximal: 'rightHand',
      rightLittleIntermediate: 'rightLittleProximal',
      rightLittleDistal: 'rightLittleIntermediate',
      leftEye: 'head',
    }[name];
    return parent ? BONE_NAMES_53.indexOf(parent) : -1;
  }),
);

export const REST_HIP_HEIGHT = 0.92;

/** 校验元数据中的骨架哈希、采样率与骨骼数 */
export function validateAssetMetadata(meta) {
  if (!meta || typeof meta !== 'object') {
    throw new Error('Asset metadata must be a non-null object');
  }
  if (meta.sampleRateHz !== SAMPLE_RATE_HZ) {
    throw new Error(`Sample rate mismatch: expected ${SAMPLE_RATE_HZ}Hz, got ${meta.sampleRateHz}`);
  }
  if (meta.boneCount !== BONE_NAMES_53.length) {
    throw new Error(`Bone count mismatch: expected ${BONE_NAMES_53.length}, got ${meta.boneCount}`);
  }
  if (meta.skeletonHash && meta.skeletonHash !== EXPECTED_SKELETON_HASH) {
    throw new Error(`Skeleton hash mismatch: expected ${EXPECTED_SKELETON_HASH}, got ${meta.skeletonHash}`);
  }
  return true;
}
