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
