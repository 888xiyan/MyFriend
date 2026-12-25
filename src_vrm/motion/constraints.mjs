/**
 * 第 6 层：姿态混合与求解层 — 双脚 FK 支撑检测、骨长/限位硬验收与带约束求解。
 *
 * 管线对应：
 * - 基于 53 骨静息骨长的前向运动学，计算左右脚世界位置、离地高度与水平滑移
 * - 带约束求解（最多 4 轮求解 / 8 轮恢复）
 * - 失败时回退并保留上一帧可行姿态
 * - 骨长与关节限位硬验收
 */

import { BONE_NAMES_53, CORE_BONE_INDICES_21, GROUND_Y } from '../assets/schema.mjs';
import { footSolePosition, forwardKinematics } from './fk.mjs';
import { quatApplyRotVec, quatToRotVec, rotVecToQuat } from './quat.mjs';

/** 简化的关键关节旋转限位（弧度） */
export const JOINT_LIMITS = Object.freeze({
  spine: 0.75,
  chest: 0.65,
  upperChest: 0.55,
  neck: 0.85,
  head: 1.05,
  leftUpperArm: 2.35,
  rightUpperArm: 2.35,
  leftLowerArm: 2.45,
  rightLowerArm: 2.45,
  leftUpperLeg: 1.9,
  rightUpperLeg: 1.9,
  leftLowerLeg: 2.2,
  rightLowerLeg: 2.2,
});

const CONTACT_HEIGHT = 0.035;
const CONTACT_SPEED = 0.03; // 每帧水平位移（米），20Hz 下约 0.6 m/s

function horizSpeed(cur, prev) {
  if (!prev) return 0;
  return Math.hypot(cur[0] - prev[0], cur[2] - prev[2]);
}

function heightContact(height) {
  if (height < -0.04) return 0;
  return Math.max(0, 1 - Math.max(0, height - GROUND_Y) / CONTACT_HEIGHT);
}

function contactWeight(height, speed) {
  const planted = heightContact(height);
  const speedScore = Math.max(0, 1 - speed / CONTACT_SPEED);
  return Math.max(0, Math.min(1, planted * (0.45 + 0.55 * speedScore)));
}

function isPlanted(height) {
  return heightContact(height) >= 0.55;
}

/** 基于双脚 FK 的支撑接触检测 */
export function detectSupportContact(pose, prevPose = null) {
  const fk = forwardKinematics(pose);
  const prevFk = prevPose ? forwardKinematics(prevPose) : null;
  const leftSole = footSolePosition(fk, 'left');
  const rightSole = footSolePosition(fk, 'right');
  const prevLeft = prevFk ? footSolePosition(prevFk, 'left') : null;
  const prevRight = prevFk ? footSolePosition(prevFk, 'right') : null;

  const leftHeight = leftSole[1] - GROUND_Y;
  const rightHeight = rightSole[1] - GROUND_Y;
  const leftSpeed = horizSpeed(leftSole, prevLeft);
  const rightSpeed = horizSpeed(rightSole, prevRight);
  const leftFoot = contactWeight(leftHeight, leftSpeed);
  const rightFoot = contactWeight(rightHeight, rightSpeed);
  const leftPlanted = isPlanted(leftHeight);
  const rightPlanted = isPlanted(rightHeight);
  const support = Math.max(leftFoot, rightFoot);
  const supportHeight =
    support > 1e-6
      ? (leftSole[1] * leftFoot + rightSole[1] * rightFoot) / Math.max(1e-6, leftFoot + rightFoot)
      : Math.min(leftSole[1], rightSole[1]);
  const heightError = supportHeight - GROUND_Y;
  const grounded = leftPlanted || rightPlanted;
  const slip = (leftPlanted && leftSpeed > CONTACT_SPEED) || (rightPlanted && rightSpeed > CONTACT_SPEED);

  return {
    leftFoot,
    rightFoot,
    leftHeight,
    rightHeight,
    leftSpeed,
    rightSpeed,
    leftSole,
    rightSole,
    heightError,
    grounded,
    slip,
  };
}

/** 钳位单关节旋转矢量到生理限位 */
function clampRotVec(q, maxAngle) {
  const rv = quatToRotVec(q);
  const mag = Math.hypot(rv[0], rv[1], rv[2]);
  if (mag <= maxAngle || mag < 1e-8) return { quat: q, clamped: false };
  const s = maxAngle / mag;
  return { quat: rotVecToQuat([rv[0] * s, rv[1] * s, rv[2] * s]), clamped: true };
}

/** 骨长与关节限位硬验收 */
export function verifyHardConstraints(pose, expectedRootHeightRange = [0.55, 1.25]) {
  const [minY, maxY] = expectedRootHeightRange;
  const rootY = pose.rootPos[1];
  if (!Number.isFinite(rootY) || rootY < minY || rootY > maxY) {
    return { ok: false, reason: `rootY out of range: ${rootY.toFixed(3)}` };
  }

  for (let i = 0; i < pose.rotations.length; i++) {
    const q = pose.rotations[i];
    const norm = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > 1e-2) {
      return { ok: false, reason: `non-unit quaternion at bone ${BONE_NAMES_53[i]}` };
    }
    const name = BONE_NAMES_53[i];
    const limit = JOINT_LIMITS[name];
    if (limit !== undefined) {
      const rv = quatToRotVec(q);
      const mag = Math.hypot(rv[0], rv[1], rv[2]);
      if (mag > limit + 1e-3) {
        return { ok: false, reason: `joint limit exceeded at ${name}: ${mag.toFixed(3)} > ${limit}` };
      }
    }
  }

  const contact = detectSupportContact(pose);
  if (contact.leftHeight < -0.04 || contact.rightHeight < -0.04) {
    return { ok: false, reason: 'foot penetrated ground' };
  }
  return { ok: true, reason: null };
}

/**
 * 带约束求解器。
 * 目标：支撑脚落到地面、抑制滑步、核心关节限位投影；失败则回退上一帧。
 */
export class ConstrainedPoseSolver {
  constructor({ maxSolverRounds = 4, maxRecoveryRounds = 8 } = {}) {
    this.maxSolverRounds = maxSolverRounds;
    this.maxRecoveryRounds = maxRecoveryRounds;
  }

  solve(targetPose, lastFeasiblePose) {
    let cur = {
      rootPos: [...targetPose.rootPos],
      rotations: targetPose.rotations.map((q) => [...q]),
    };

    let contact = detectSupportContact(cur, lastFeasiblePose);
    let solverRounds = 0;
    let recoveryRounds = 0;
    let residual = Math.abs(contact.heightError);

    for (let r = 0; r < this.maxSolverRounds; r++) {
      solverRounds += 1;
      contact = detectSupportContact(cur, lastFeasiblePose);
      const damping = 0.65;
      if (contact.grounded && Math.abs(contact.heightError) > 1e-4) {
        cur.rootPos[1] -= contact.heightError * damping;
      }

      if (contact.slip && lastFeasiblePose) {
        cur.rootPos[0] = cur.rootPos[0] * 0.35 + lastFeasiblePose.rootPos[0] * 0.65;
        cur.rootPos[2] = cur.rootPos[2] * 0.35 + lastFeasiblePose.rootPos[2] * 0.65;
      }

      let maxViolation = 0;
      for (const idx of CORE_BONE_INDICES_21) {
        const name = BONE_NAMES_53[idx];
        const limit = JOINT_LIMITS[name];
        if (limit === undefined) continue;
        const { quat, clamped } = clampRotVec(cur.rotations[idx], limit);
        if (clamped) {
          cur.rotations[idx] = quat;
          maxViolation += 0.05;
        }
      }

      residual = Math.abs(contact.heightError) + maxViolation + (contact.slip ? 0.02 : 0);
      if (residual < 1e-3) break;
    }

    contact = detectSupportContact(cur, lastFeasiblePose);
    let check = verifyHardConstraints(cur);
    while (!check.ok && recoveryRounds < this.maxRecoveryRounds && lastFeasiblePose) {
      recoveryRounds += 1;
      const alpha = recoveryRounds / this.maxRecoveryRounds;
      cur.rootPos = cur.rootPos.map(
        (v, i) => v * (1 - alpha) + lastFeasiblePose.rootPos[i] * alpha,
      );
      cur.rotations = cur.rotations.map((q, i) => {
        const prev = lastFeasiblePose.rotations[i];
        const delta = quatToRotVec(q).map((c, k) => (quatToRotVec(prev)[k] - c) * alpha);
        return quatApplyRotVec(q, delta);
      });
      check = verifyHardConstraints(cur);
    }

    contact = detectSupportContact(cur, lastFeasiblePose);
    if (!check.ok && lastFeasiblePose) {
      return {
        pose: {
          rootPos: [...lastFeasiblePose.rootPos],
          rotations: lastFeasiblePose.rotations.map((q) => [...q]),
        },
        contact,
        solverRounds,
        recoveryRounds,
        residual,
        fallbackUsed: true,
        constraintCheck: check,
      };
    }

    return {
      pose: cur,
      contact,
      solverRounds,
      recoveryRounds,
      residual,
      fallbackUsed: false,
      constraintCheck: check,
    };
  }
}
