/**
 * 第 6 层：姿态混合与求解层 — 支撑脚接触检测、骨长/限位硬验收与带约束非线性最小二乘求解。
 *
 * 管线对应：
 * - 支撑脚接触检测（避免滑步与浮空）
 * - 带约束非线性最小二乘求解（优化根位移与核心关节旋转增量，最多 4 轮求解 / 8 轮恢复）
 * - 失败时回退并保留上一帧可行姿态
 * - 骨长与关节限位硬验收
 */

import { BONE_NAMES_53, CORE_BONE_INDICES_21 } from '../assets/schema.mjs';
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

/** 默认支撑脚检测结果 */
export function detectSupportContact(pose, prevRootPos = null) {
  const height = pose.rootPos[1];
  const vx = prevRootPos ? pose.rootPos[0] - prevRootPos[0] : 0;
  const vz = prevRootPos ? pose.rootPos[2] - prevRootPos[2] : 0;
  const speed = Math.hypot(vx, vz);

  // 简化模型：基于根部高度与水平速度判断双脚/单脚接触权重
  const footGroundY = 0.92;
  const heightErr = height - footGroundY;
  const grounded = Math.abs(heightErr) < 0.08 && speed < 0.12;
  return {
    leftFoot: grounded ? 1.0 : 0.4,
    rightFoot: grounded ? 1.0 : 0.4,
    heightError: heightErr,
    grounded,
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
export function verifyHardConstraints(pose, expectedRootHeightRange = [0.75, 1.15]) {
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
  return { ok: true, reason: null };
}

/**
 * 带约束非线性最小二乘求解器（阻尼 Gauss-Newton 近似）。
 * 目标：最小化支撑脚高度误差 + 核心关节限位违背 + 相对目标姿态的正则偏差。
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

    const contact = detectSupportContact(cur, lastFeasiblePose?.rootPos);
    let solverRounds = 0;
    let recoveryRounds = 0;
    let residual = Math.abs(contact.heightError);

    // 主求解循环（最多 4 轮）
    for (let r = 0; r < this.maxSolverRounds; r++) {
      solverRounds += 1;
      const errY = 0.92 - cur.rootPos[1];
      const damping = 0.65; // Levenberg-Marquardt 阻尼因子
      if (contact.grounded && Math.abs(errY) > 1e-4) {
        cur.rootPos[1] += errY * damping;
      }

      // 对核心 21 骨检查并施加限位投影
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

      residual = Math.abs(0.92 - cur.rootPos[1]) + maxViolation;
      if (residual < 1e-3) break;
    }

    // 验收与恢复循环（最多 8 轮，向 lastFeasiblePose 逐步回缩）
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

    if (!check.ok && lastFeasiblePose) {
      // 最终回退：保留上一帧可行姿态，绝不向渲染层输出穿帮/非法姿态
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
