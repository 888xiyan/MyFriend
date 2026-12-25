/**
 * 第 6 层：姿态混合与求解层 — 四元数局部切空间临界阻尼平滑器。
 *
 * 差异化自然频率（Hz）：
 * - 躯干与下肢：0.85 ~ 1.6 Hz（稳重、防晃）
 * - 手臂与手部：0.90 ~ 4.5 Hz（响应迅速、无过冲）
 */

import { ARM_BONES, BONE_NAMES_53, TORSO_BONES } from '../assets/schema.mjs';
import { quatApplyRotVec, quatLogDiff } from './quat.mjs';

const TORSO_SET = new Set(TORSO_BONES);
const ARM_SET = new Set(ARM_BONES);

/** 单标量临界阻尼弹簧步进（精确解析近似） */
function stepCriticallyDamped(error, vel, omega, dt) {
  // x'' + 2*omega*x' + omega^2*x = 0, 其中 x = cur - target = -error
  const x = -error;
  const expTerm = Math.exp(-omega * dt);
  const c1 = x;
  const c2 = vel + omega * x;
  const newX = (c1 + c2 * dt) * expTerm;
  const newV = (c2 - omega * (c1 + c2 * dt)) * expTerm;
  return { delta: newX - x, newVel: newV };
}

export class TangentSpaceSmoother {
  constructor({ torsoFreqHz = 1.2, armFreqHz = 2.8, fingerFreqHz = 3.5 } = {}) {
    this.torsoFreqHz = Math.max(0.85, Math.min(1.6, torsoFreqHz));
    this.armFreqHz = Math.max(0.9, Math.min(4.5, armFreqHz));
    this.fingerFreqHz = fingerFreqHz;
    this.curPose = null;
    this.angVel = BONE_NAMES_53.map(() => [0, 0, 0]);
    this.posVel = [0, 0, 0];
  }

  /** 根据骨骼分组返回固有角频率 omega = 2*pi*f */
  #boneOmega(boneName) {
    if (TORSO_SET.has(boneName)) return 2 * Math.PI * this.torsoFreqHz;
    if (ARM_SET.has(boneName)) return 2 * Math.PI * this.armFreqHz;
    return 2 * Math.PI * this.fingerFreqHz;
  }

  reset(initialPose) {
    this.curPose = {
      rootPos: [...initialPose.rootPos],
      rotations: initialPose.rotations.map((q) => [...q]),
    };
    this.angVel = BONE_NAMES_53.map(() => [0, 0, 0]);
    this.posVel = [0, 0, 0];
  }

  /** 在四元数局部切空间执行一步临界阻尼平滑 */
  step(targetPose, dt) {
    if (!this.curPose) {
      this.reset(targetPose);
      return { pose: this.curPose, angularVelocities: this.angVel };
    }

    const posOmega = 2 * Math.PI * this.torsoFreqHz;
    const nextRootPos = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const err = targetPose.rootPos[k] - this.curPose.rootPos[k];
      const { delta, newVel } = stepCriticallyDamped(err, this.posVel[k], posOmega, dt);
      nextRootPos[k] = this.curPose.rootPos[k] + delta;
      this.posVel[k] = newVel;
    }

    const nextRotations = new Array(targetPose.rotations.length);
    for (let i = 0; i < targetPose.rotations.length; i++) {
      const omega = this.#boneOmega(BONE_NAMES_53[i]);
      const errVec = quatLogDiff(this.curPose.rotations[i], targetPose.rotations[i]);
      const stepVec = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const { delta, newVel } = stepCriticallyDamped(errVec[k], this.angVel[i][k], omega, dt);
        stepVec[k] = delta;
        this.angVel[i][k] = newVel;
      }
      nextRotations[i] = quatApplyRotVec(this.curPose.rotations[i], stepVec);
    }

    this.curPose = { rootPos: nextRootPos, rotations: nextRotations };
    return {
      pose: {
        rootPos: [...this.curPose.rootPos],
        rotations: this.curPose.rotations.map((q) => [...q]),
      },
      angularVelocities: this.angVel,
    };
  }
}
