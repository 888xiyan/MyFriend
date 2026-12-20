/**
 * 第 6 层：基于静息骨长的 53 骨前向运动学。
 * 输出各骨世界坐标，供双脚支撑检测使用。
 */

import {
  BONE_NAMES_53,
  BONE_PARENT_INDEX,
  GROUND_Y,
  REST_HIP_HEIGHT,
  REST_LOCAL_OFFSETS,
} from '../assets/schema.mjs';
import { quatConj, quatMul, quatNormalize } from './quat.mjs';

const BONE_INDEX = Object.freeze(Object.fromEntries(BONE_NAMES_53.map((name, i) => [name, i])));

export function quatRotateVec3(q, v) {
  const qn = quatNormalize(q);
  const rotated = quatMul(quatMul(qn, [v[0], v[1], v[2], 0]), quatConj(qn));
  return [rotated[0], rotated[1], rotated[2]];
}

/** 计算 53 骨世界位置与世界旋转 */
export function forwardKinematics(pose) {
  const worldPos = new Array(BONE_NAMES_53.length);
  const worldRot = new Array(BONE_NAMES_53.length);
  const root = pose.rootPos ?? [0, REST_HIP_HEIGHT, 0];

  for (let i = 0; i < BONE_NAMES_53.length; i++) {
    const name = BONE_NAMES_53[i];
    const localRot = pose.rotations[i] ?? [0, 0, 0, 1];
    const parent = BONE_PARENT_INDEX[i];
    if (parent < 0) {
      worldRot[i] = quatNormalize(localRot);
      worldPos[i] = [root[0], root[1], root[2]];
      continue;
    }
    const offset = REST_LOCAL_OFFSETS[name] ?? [0, 0, 0];
    const parentRot = worldRot[parent];
    const parentPos = worldPos[parent];
    const rotated = quatRotateVec3(parentRot, offset);
    worldRot[i] = quatNormalize(quatMul(parentRot, localRot));
    worldPos[i] = [parentPos[0] + rotated[0], parentPos[1] + rotated[1], parentPos[2] + rotated[2]];
  }

  return { worldPos, worldRot, boneIndex: BONE_INDEX };
}

export function footSolePosition(fk, side) {
  const foot = fk.worldPos[BONE_INDEX[`${side}Foot`]];
  const toes = fk.worldPos[BONE_INDEX[`${side}Toes`]];
  return [
    (foot[0] + toes[0]) * 0.5,
    Math.min(foot[1], toes[1]),
    (foot[2] + toes[2]) * 0.5,
  ];
}

/** 将根高度平移，使较低一侧脚底落到地面附近 */
export function snapRootToGround(pose, clearance = 0.008) {
  const fk = forwardKinematics({
    rootPos: [pose.rootPos[0], 0, pose.rootPos[2]],
    rotations: pose.rotations,
  });
  const left = footSolePosition(fk, 'left');
  const right = footSolePosition(fk, 'right');
  const soleY = Math.min(left[1], right[1]);
  return {
    rootPos: [pose.rootPos[0], GROUND_Y + clearance - soleY, pose.rootPos[2]],
    rotations: pose.rotations,
  };
}

export { BONE_INDEX };
