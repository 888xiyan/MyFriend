/**
 * 第 6 层：姿态混合与求解层 — 20Hz 主控管线（对应文档中的 motion/v9/controller.mjs）。
 *
 * 每帧执行顺序：
 * 1. 底座轨迹查表采样（chat 原型 48 选 1 / idle 13 选 1） + 接缝三次 Hermite 衰减残差
 * 2. 叠加局部动作轨道（五次缓动包络 + 四元数 slerp 融合）
 * 3. 叠加自发朝向模型输出的 hips yaw 增量
 * 4. 支撑脚接触检测 + 带约束非线性最小二乘求解（4 轮求解 / 8 轮恢复 / 失败回退）
 * 5. 四元数局部切空间临界阻尼平滑（躯干 0.85~1.6Hz、手臂 0.9~4.5Hz）
 * 6. 骨长与关节限位硬验收，连同面部表情权重一起输出给第 1 层渲染
 */

import { BONE_NAMES_53, CORE_BONE_INDICES_21, EXPRESSION_TO_VRM, FRAME_DT } from '../assets/schema.mjs';
import { adaptiveFadeFrames, blendLocalTrack, SeamResidualBlender } from './blending.mjs';
import { ConstrainedPoseSolver, verifyHardConstraints } from './constraints.mjs';
import { quatAngle, quatApplyRotVec, quatToRotVec } from './quat.mjs';
import { TangentSpaceSmoother } from './smoother.mjs';

export class MotionController {
  constructor({
    trajectoryStore,
    bodyTransition,
    headingModel,
    basePolicy,
    skillSelector,
    ar4Prior,
  }) {
    this.store = trajectoryStore;
    this.bodyTransition = bodyTransition;
    this.headingModel = headingModel;
    this.basePolicy = basePolicy;
    this.skillSelector = skillSelector;
    this.ar4Prior = ar4Prior;

    this.seamBlender = new SeamResidualBlender(10);
    this.solver = new ConstrainedPoseSolver({ maxSolverRounds: 4, maxRecoveryRounds: 8 });
    this.smoother = new TangentSpaceSmoother({ torsoFreqHz: 1.2, armFreqHz: 2.8 });

    this.frameCount = 0;
    this.currentBaseState = 0; // 0=chat, 1..13=idle, 14=activity
    this.currentCode = 0;
    this.prevCode = 0;
    this.codeFrame = 0;
    this.currentYaw = 0;
    this.yawHistory = [0, 0, 0, 0];

    this.activeLocal = null; // { clipId, localFrame, totalFrames, fadeFrames, cycles }
    this.currentExpression = 'neutral';
    this.lastFeasiblePose = null;
    this.lastAngVel = BONE_NAMES_53.map(() => [0, 0, 0]);
    this.isSpeaking = false;
    this.isResting = false;
    this.activityIntensity = 0.35;
  }

  /** 设置当前情绪表情 */
  setExpression(expression) {
    if (EXPRESSION_TO_VRM[expression]) {
      this.currentExpression = expression;
    }
  }

  /** 触发一个经防火墙校验的局部动作 */
  triggerAction({ actionKey, intent = null, semanticIndex = null, cycles = null }) {
    const coreFeatures = this.#extractCore126Features();
    const chosen = this.skillSelector.select({
      intent: intent ?? (actionKey ? { actionKey } : null),
      expression: this.currentExpression,
      semanticIndex,
      coreFeatures126: coreFeatures,
      fallbackKey: actionKey,
      availableClipIds: [...this.store.localClips.keys()],
    });
    const clipId = this.store.localClips.has(actionKey)
      ? actionKey
      : (chosen.clipId && this.store.localClips.has(chosen.clipId) ? chosen.clipId : actionKey);
    const clip = this.store.localClips.get(clipId);
    if (!clip) return false;

    const repeat = Math.max(1, Math.min(4, cycles ?? chosen.cycles));
    const totalFrames = clip.frameCount * repeat;
    const firstFrame = this.store.sampleLocalClip(clipId, 0, repeat);
    const refQ = this.lastFeasiblePose?.rotations[7] ?? [0, 0, 0, 1];
    const targetQ = firstFrame?.pose.rotations[7] ?? [0, 0, 0, 1];
    const fadeFrames = adaptiveFadeFrames(quatAngle(refQ, targetQ), 5, 14);

    this.activeLocal = {
      clipId,
      localFrame: 0,
      totalFrames,
      fadeFrames,
      cycles: repeat,
    };
    return true;
  }

  /** 释放当前局部动作，回到自然底座 */
  releaseAction() {
    this.activeLocal = null;
  }

  /**
   * 从剧场上报的 actor_state.pose 初始化平滑器与上一帧基准，避免新回合起手跳变。
   * 支持 { root_pos, rotations } 或 { rootPos, rotations }。
   */
  seedFromExternalPose(extPose) {
    if (!extPose || !Array.isArray(extPose.rotations) || extPose.rotations.length !== BONE_NAMES_53.length) {
      return false;
    }
    const rootRaw = extPose.rootPos ?? extPose.root_pos;
    const rootPos = Array.isArray(rootRaw) && rootRaw.length === 3
      ? [Number(rootRaw[0]) || 0, Number(rootRaw[1]) || 0.92, Number(rootRaw[2]) || 0]
      : (this.lastFeasiblePose ? [...this.lastFeasiblePose.rootPos] : [0, 0.92, 0]);
    const rotations = extPose.rotations.map((q) => {
      if (!Array.isArray(q) || q.length !== 4) return [0, 0, 0, 1];
      const norm = Math.hypot(q[0], q[1], q[2], q[3]);
      if (!Number.isFinite(norm) || norm < 1e-6) return [0, 0, 0, 1];
      return [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm];
    });
    const pose = { rootPos, rotations };
    this.lastFeasiblePose = pose;
    this.smoother.reset(pose);
    return true;
  }

  /** 提取 21 个主干关节的 126 维特征（63 维旋转矢量 + 63 维角速度） */
  #extractCore126Features() {
    const feats = new Float32Array(126);
    if (!this.lastFeasiblePose) return feats;
    for (let i = 0; i < CORE_BONE_INDICES_21.length; i++) {
      const idx = CORE_BONE_INDICES_21[i];
      const rv = quatToRotVec(this.lastFeasiblePose.rotations[idx]);
      const av = this.lastAngVel[idx] ?? [0, 0, 0];
      feats[i * 3 + 0] = rv[0];
      feats[i * 3 + 1] = rv[1];
      feats[i * 3 + 2] = rv[2];
      feats[63 + i * 3 + 0] = av[0];
      feats[63 + i * 3 + 1] = av[1];
      feats[63 + i * 3 + 2] = av[2];
    }
    return feats;
  }

  /** 推进一帧 20Hz 控制管线 */
  step(dt = FRAME_DT) {
    this.frameCount += 1;

    // 1. 每 4 秒（80 帧）根据策略与转移模型切换底座原型/状态
    let basePose;
    if (this.codeFrame >= 80) {
      const prevPose = this.lastFeasiblePose ?? this.store.sampleBaseCode(this.currentCode, 0);
      const nextState = this.basePolicy.step({
        lastState: this.currentBaseState,
        isResting: this.isResting,
        isSpeaking: this.isSpeaking,
        activityIntensity: this.activityIntensity,
      });
      this.currentBaseState = nextState.stateId;
      const nextCode = this.bodyTransition.sampleNext(this.prevCode, this.currentCode);
      this.prevCode = this.currentCode;
      this.currentCode = nextCode;
      this.codeFrame = 0;
      const newPose =
        this.currentBaseState >= 1 && this.currentBaseState <= 13
          ? this.store.sampleIdle(this.currentBaseState - 1, 0)
          : this.store.sampleBaseCode(this.currentCode, 0);
      this.seamBlender.trigger(prevPose, newPose);
    }

    if (this.currentBaseState >= 1 && this.currentBaseState <= 13) {
      basePose = this.store.sampleIdle(this.currentBaseState - 1, this.codeFrame);
    } else {
      basePose = this.store.sampleBaseCode(this.currentCode, this.codeFrame);
    }
    this.codeFrame += 1;
    let targetPose = this.seamBlender.apply(basePose);

    // 2. 每 0.25s（5 帧）调用自发朝向模型更新 hips yaw
    if (this.frameCount % 5 === 0) {
      const heading = this.headingModel.predict({
        prevToken: this.prevCode,
        nextToken: this.currentCode,
        currentYaw: this.currentYaw,
        yawVelHistory: this.yawHistory,
      });
      const priorVel = this.ar4Prior.predict(this.yawHistory);
      const blendedVel = 0.85 * heading.relativeAngVel + 0.15 * priorVel;
      this.currentYaw += blendedVel * 0.25;
      this.yawHistory = [blendedVel, ...this.yawHistory.slice(0, 3)];
    }
    targetPose = {
      rootPos: [...targetPose.rootPos],
      rotations: targetPose.rotations.map((q, idx) =>
        idx === 0 ? quatApplyRotVec(q, [0, this.currentYaw * 0.35, 0]) : q,
      ),
    };

    // 3. 局部动作轨道混合（五次缓动包络 + 四元数 slerp）
    if (this.activeLocal) {
      const sampled = this.store.sampleLocalClip(
        this.activeLocal.clipId,
        this.activeLocal.localFrame,
        this.activeLocal.cycles,
      );
      if (sampled) {
        const f = this.activeLocal.localFrame;
        const fade = this.activeLocal.fadeFrames;
        const remain = this.activeLocal.totalFrames - 1 - f;
        const w = Math.min(1, f / Math.max(1, fade), remain / Math.max(1, fade));
        targetPose = blendLocalTrack(targetPose, sampled.pose, sampled.mask, w);
        this.activeLocal.localFrame += 1;
        if (this.activeLocal.localFrame >= this.activeLocal.totalFrames) {
          this.activeLocal = null;
        }
      } else {
        this.activeLocal = null;
      }
    }

    // 4. 约束求解（4 轮求解 / 8 轮恢复 / 失败回退）
    const solved = this.solver.solve(targetPose, this.lastFeasiblePose);

    // 5. 切空间临界阻尼平滑
    const smoothed = this.smoother.step(solved.pose, dt);
    this.lastAngVel = smoothed.angularVelocities;

    // 6. 最终硬验收
    const finalCheck = verifyHardConstraints(smoothed.pose);
    const outputPose = finalCheck.ok
      ? smoothed.pose
      : (this.lastFeasiblePose ?? solved.pose);
    this.lastFeasiblePose = outputPose;

    return {
      frame: this.frameCount,
      pose: outputPose,
      expression: this.currentExpression,
      expressionWeights: EXPRESSION_TO_VRM[this.currentExpression] ?? EXPRESSION_TO_VRM.neutral,
      telemetry: {
        baseState: this.currentBaseState,
        codeId: this.currentCode,
        yaw: this.currentYaw,
        grounded: solved.contact.grounded,
        solverRounds: solved.solverRounds,
        recoveryRounds: solved.recoveryRounds,
        residual: solved.residual,
        fallbackUsed: solved.fallbackUsed || !finalCheck.ok,
        activeAction: this.activeLocal?.clipId ?? null,
      },
    };
  }
}
