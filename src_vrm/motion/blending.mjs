/**
 * 第 6 层：姿态混合与求解层 — 接缝三次 Hermite 衰减残差与五次缓动包络多轨道混合。
 */

import { BONE_NAMES_53 } from '../assets/schema.mjs';
import { quatApplyRotVec, quatLogDiff, quatSlerp } from './quat.mjs';

/** 五次平滑缓动（C2 连续：起止一阶与二阶导数均为 0） */
export function quinticEase(t) {
  const u = Math.max(0, Math.min(1, t));
  return u * u * u * (u * (u * 6 - 15) + 10);
}

/** 三次 Hermite 衰减核：u=0 时为 1，u=1 时为 0，两端导数为 0 */
export function cubicHermiteDecay(u) {
  const t = Math.max(0, Math.min(1, u));
  return 1 - (3 * t * t - 2 * t * t * t);
}

/** 根据角距自适应计算局部轨道淡入/淡出帧数 */
export function adaptiveFadeFrames(angularDistRad, minFrames = 4, maxFrames = 14) {
  const ratio = Math.min(1, Math.max(0, angularDistRad / Math.PI));
  return Math.round(minFrames + ratio * (maxFrames - minFrames));
}

/**
 * 接缝残差衰减器：切换底座原型或待机片段时，
 * 记录切换瞬间的旋转残差，在接下来 N 帧内用三次 Hermite 衰减消除跳变。
 */
export class SeamResidualBlender {
  constructor(fadeFrames = 10) {
    this.fadeFrames = fadeFrames;
    this.residuals = null; // Array<[rx, ry, rz]>
    this.posResidual = [0, 0, 0];
    this.elapsed = fadeFrames;
  }

  /** 在片段切换瞬间触发：记录 prevPose 相对 newTargetPose 的残差 */
  trigger(prevPose, newTargetPose) {
    const n = newTargetPose.rotations.length;
    this.residuals = new Array(n);
    for (let i = 0; i < n; i++) {
      this.residuals[i] = quatLogDiff(newTargetPose.rotations[i], prevPose.rotations[i]);
    }
    this.posResidual = [
      prevPose.rootPos[0] - newTargetPose.rootPos[0],
      prevPose.rootPos[1] - newTargetPose.rootPos[1],
      prevPose.rootPos[2] - newTargetPose.rootPos[2],
    ];
    this.elapsed = 0;
  }

  /** 对当前采样帧应用衰减后的接缝残差 */
  apply(targetPose) {
    if (!this.residuals || this.elapsed >= this.fadeFrames) {
      return targetPose;
    }
    const alpha = cubicHermiteDecay(this.elapsed / Math.max(1, this.fadeFrames));
    this.elapsed += 1;

    const rotations = targetPose.rotations.map((q, i) => {
      const r = this.residuals[i];
      if (!r) return q;
      return quatApplyRotVec(q, [r[0] * alpha, r[1] * alpha, r[2] * alpha]);
    });

    const rootPos = [
      targetPose.rootPos[0] + this.posResidual[0] * alpha,
      targetPose.rootPos[1] + this.posResidual[1] * alpha,
      targetPose.rootPos[2] + this.posResidual[2] * alpha,
    ];

    return { rootPos, rotations };
  }
}

/**
 * 局部轨道五次缓动包络 slerp 混合。
 * 仅对 mask 指定的骨骼进行混合，其余骨骼保持底座姿态。
 */
export function blendLocalTrack(basePose, localPose, boneMask, envelopeWeight) {
  const w = quinticEase(envelopeWeight);
  if (w <= 1e-6) return basePose;

  const rotations = basePose.rotations.map((baseQ, idx) => {
    const name = BONE_NAMES_53[idx];
    if (!boneMask.has(name)) return baseQ;
    return quatSlerp(baseQ, localPose.rotations[idx], w);
  });

  return {
    rootPos: [...basePose.rootPos],
    rotations,
  };
}
