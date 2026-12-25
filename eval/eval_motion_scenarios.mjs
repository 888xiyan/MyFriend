#!/usr/bin/env node
/**
 * 评估二（物理/管线部分）：5 类复杂运动离线回放评测
 *
 * 1. 快速连招切换（30s）
 * 2. 上下半身并行（60s）
 * 3. 极端节奏变化（45s）
 * 4. 长稳随机漫游（10 分钟 = 600s = 12,000 帧）
 * 5. 异常抢占注入（30s）
 *
 * 指标：
 * - 接缝角速度峰值 (Seam Angular Velocity Spike, rad/s)
 * - 支撑脚滑移 (Foot Skating, cm/s)
 * - 约束回退率 (fallbackCount / totalFrames)
 * - 求解轮数均值 / P95
 * - 单帧控制耗时 P50 / P95 / Max (ms)
 * - 长稳漫游 token 覆盖率与信息熵 (Shannon entropy, max log2(48) ≈ 5.585 bits)
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAvatarEngine, BASE_CODE_COUNT, CORE_BONE_INDICES_21, FRAME_DT, SAMPLE_RATE_HZ, forwardKinematics, footSolePosition } from '../src_vrm/index.mjs';
import { quatAngle } from '../src_vrm/motion/quat.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(4));
}

function shannonEntropy(counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let h = 0;
  for (const c of Object.values(counts)) {
    if (c <= 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return Number(h.toFixed(4));
}

function runScenario(name, totalSeconds, onTick) {
  const engine = createAvatarEngine({ seed: 13 });
  const mc = engine.motionController;
  const totalFrames = totalSeconds * SAMPLE_RATE_HZ;

  const frameTimes = [];
  const seamAngVels = [];
  const allPeakAngVels = [];
  const footSlipCmPerSec = [];
  const solverRounds = [];
  const recoveryRounds = [];
  let fallbackCount = 0;
  let groundedFrames = 0;
  let eventFrames = [];

  const tokenCounts = {};
  const baseStateCounts = {};

  let prevPose = null;
  let prevLeftFoot = null;
  let prevRightFoot = null;
  let prevAction = null;
  let prevCode = mc.currentCode;
  let seamWindowLeft = 0;
  let seamPeak = 0;

  for (let f = 0; f < totalFrames; f++) {
    const fired = onTick(f, mc);
    if (fired) eventFrames.push(f);

    const t0 = performance.now();
    const out = mc.step(FRAME_DT);
    const dtMs = performance.now() - t0;
    frameTimes.push(dtMs);

    const tel = out.telemetry;
    if (tel.fallbackUsed) fallbackCount += 1;
    solverRounds.push(tel.solverRounds);
    recoveryRounds.push(tel.recoveryRounds);

    tokenCounts[tel.codeId] = (tokenCounts[tel.codeId] || 0) + 1;
    baseStateCounts[tel.baseState] = (baseStateCounts[tel.baseState] || 0) + 1;

    // Detect seam event (code switch, action start/stop, or explicit trigger)
    if (fired || tel.codeId !== prevCode || tel.activeAction !== prevAction) {
      if (seamWindowLeft > 0) seamAngVels.push(Number(seamPeak.toFixed(4)));
      seamWindowLeft = 3;
      seamPeak = 0;
    }
    prevCode = tel.codeId;
    prevAction = tel.activeAction;

    // Compute core joint peak angular velocity
    if (prevPose) {
      let maxAv = 0;
      for (const boneIdx of CORE_BONE_INDICES_21) {
        const ang = quatAngle(prevPose.rotations[boneIdx], out.pose.rotations[boneIdx]);
        const av = ang / FRAME_DT;
        if (av > maxAv) maxAv = av;
      }
      allPeakAngVels.push(maxAv);
      if (seamWindowLeft > 0) {
        if (maxAv > seamPeak) seamPeak = maxAv;
        seamWindowLeft -= 1;
        if (seamWindowLeft === 0) seamAngVels.push(Number(seamPeak.toFixed(4)));
      }
    }

    // Foot skating on grounded frames (horizontal displacement cm/s)
    const fk = forwardKinematics(out.pose);
    const lf = footSolePosition(fk, 'left');
    const rf = footSolePosition(fk, 'right');
    if (tel.grounded && prevLeftFoot && prevRightFoot) {
      groundedFrames += 1;
      const dl = Math.hypot(lf[0] - prevLeftFoot[0], lf[2] - prevLeftFoot[2]) * 100 / FRAME_DT;
      const dr = Math.hypot(rf[0] - prevRightFoot[0], rf[2] - prevRightFoot[2]) * 100 / FRAME_DT;
      // Support foot is the lower/slower foot
      footSlipCmPerSec.push(Math.min(dl, dr));
    }
    prevLeftFoot = lf;
    prevRightFoot = rf;
    prevPose = out.pose;
  }

  const uniqueTokens = Object.keys(tokenCounts).length;
  const maxEntropy = Math.log2(BASE_CODE_COUNT);
  const entropy = shannonEntropy(tokenCounts);

  return {
    name,
    durationSec: totalSeconds,
    totalFrames,
    weightsMode: engine.weightsMode,
    assetMode: engine.assetMode,
    eventsTriggered: eventFrames.length,
    metrics: {
      fallbackCount,
      fallbackRate: Number((fallbackCount / Math.max(1, totalFrames)).toFixed(6)),
      groundedFrames,
      groundedRatio: Number((groundedFrames / Math.max(1, totalFrames)).toFixed(4)),
      seamCount: seamAngVels.length,
      seamAngVelP50: percentile(seamAngVels, 50),
      seamAngVelP95: percentile(seamAngVels, 95),
      seamAngVelMax: seamAngVels.length ? Math.max(...seamAngVels) : 0,
      overallAngVelP95: percentile(allPeakAngVels, 95),
      footSlipMeanCmPerSec: footSlipCmPerSec.length
        ? Number((footSlipCmPerSec.reduce((a, b) => a + b, 0) / footSlipCmPerSec.length).toFixed(3))
        : 0,
      footSlipP95CmPerSec: percentile(footSlipCmPerSec, 95),
      footSlipMaxCmPerSec: footSlipCmPerSec.length ? Number(Math.max(...footSlipCmPerSec).toFixed(3)) : 0,
      solverRoundsMean: Number((solverRounds.reduce((a, b) => a + b, 0) / Math.max(1, solverRounds.length)).toFixed(3)),
      solverRoundsMax: Math.max(...solverRounds),
      recoveryRoundsMean: Number((recoveryRounds.reduce((a, b) => a + b, 0) / Math.max(1, recoveryRounds.length)).toFixed(3)),
      frameTimeP50Ms: percentile(frameTimes, 50),
      frameTimeP95Ms: percentile(frameTimes, 95),
      frameTimeMaxMs: Number(Math.max(...frameTimes).toFixed(4)),
      uniqueTokens,
      tokenCoverage: Number((uniqueTokens / BASE_CODE_COUNT).toFixed(4)),
      tokenEntropyBits: entropy,
      tokenEntropyNorm: Number((entropy / maxEntropy).toFixed(4)),
      uniqueBaseStates: Object.keys(baseStateCounts).length,
      topTokens: Object.entries(tokenCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([tok, count]) => ({ tok: Number(tok), count, ratio: Number((count / totalFrames).toFixed(4)) })),
    },
  };
}

function main() {
  const started = Date.now();
  const scenarios = [];

  // 1. 快速连招切换 (30s): 每 0.5–1.5s 切换动作
  const combo = [
    { frame: 10, fn: (mc) => mc.triggerAction({ actionKey: 'left-向上举过头部', cycles: 1 }) },
    { frame: 30, fn: (mc) => mc.triggerAction({ actionKey: 'right-挥手', cycles: 1 }) },
    { frame: 55, fn: (mc) => mc.triggerAction({ actionKey: 'right-向上举过头部', cycles: 1 }) },
    { frame: 75, fn: (mc) => mc.releaseAction() },
    { frame: 95, fn: (mc) => mc.triggerAction({ actionKey: 'left-挥手', cycles: 1 }) },
    { frame: 120, fn: (mc) => mc.triggerAction({ actionKey: 'right-向上举过头部', cycles: 1 }) },
    { frame: 150, fn: (mc) => mc.releaseAction() },
  ];
  scenarios.push(
    runScenario('1_fast_combo', 30, (f, mc) => {
      const slot = combo.find((c) => c.frame === f % 180);
      if (!slot) return false;
      slot.fn(mc);
      return true;
    }),
  );

  // 2. 上下半身并行 (60s): chat + speaking + 情绪渐变 + 周期单手动作
  const moods = ['neutral', 'happy', 'surprised', 'sad', 'happy'];
  scenarios.push(
    runScenario('2_upper_lower_parallel', 60, (f, mc) => {
      mc.isSpeaking = true;
      mc.isResting = false;
      mc.activityIntensity = 0.55;
      if (f % 100 === 0) {
        mc.setExpression(moods[(f / 100) % moods.length]);
      }
      if (f % 120 === 20) {
        mc.triggerAction({ actionKey: (f / 120) % 2 === 0 ? 'left-挥手' : 'right-挥手', cycles: 2 });
        return true;
      }
      if (f % 120 === 90) {
        mc.triggerAction({ actionKey: 'left-向上举过头部', cycles: 1 });
        return true;
      }
      return false;
    }),
  );

  // 3. 极端节奏变化 (45s): speed=0.4 与 speed=1.8 交替（通过 cycles 与触发频率模拟）
  scenarios.push(
    runScenario('3_extreme_tempo', 45, (f, mc) => {
      const phase = Math.floor(f / 150) % 2;
      mc.activityIntensity = phase === 0 ? 0.25 : 0.9;
      if (f % 75 === 10) {
        mc.triggerAction({
          actionKey: phase === 0 ? 'left-向上举过头部' : 'right-挥手',
          intent: {
            part: 'arm',
            side: phase === 0 ? 'left' : 'right',
            action: phase === 0 ? '向上举过头部' : '挥手',
            height: phase === 0 ? 'high' : 'mid',
            amplitude: phase === 0 ? 1.0 : 0.8,
            speed: phase === 0 ? 0.4 : 1.8,
            hold: phase === 0 ? 2.5 : 0.2,
          },
          cycles: phase === 0 ? 4 : 1,
        });
        return true;
      }
      return false;
    }),
  );

  // 4. 长稳随机漫游 (10 分钟 = 600s = 12,000 帧)
  scenarios.push(
    runScenario('4_ten_min_roam', 600, (f, mc) => {
      const block = Math.floor(f / 1200) % 3;
      mc.isResting = block === 0;
      mc.isSpeaking = block === 1;
      mc.activityIntensity = block === 2 ? 0.8 : 0.3;
      return false;
    }),
  );

  // 5. 异常抢占注入 (30s): 动作执行到一半强行 release 或反向动作
  scenarios.push(
    runScenario('5_abrupt_preemption', 30, (f, mc) => {
      const m = f % 100;
      if (m === 0) {
        mc.triggerAction({ actionKey: 'left-向上举过头部', cycles: 3 });
        return true;
      }
      if (m === 18) {
        mc.triggerAction({ actionKey: 'right-向上举过头部', cycles: 2 });
        return true;
      }
      if (m === 32) {
        mc.releaseAction();
        return true;
      }
      if (m === 50) {
        mc.triggerAction({ actionKey: 'left-挥手', cycles: 3 });
        return true;
      }
      if (m === 65) {
        mc.releaseAction();
        return true;
      }
      return false;
    }),
  );

  const report = {
    at: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    baseCodeCount: BASE_CODE_COUNT,
    sampleRateHz: SAMPLE_RATE_HZ,
    scenarios,
  };

  const outPath = resolve(ROOT, 'src_vrm/docs/eval-motion-report.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

  console.log(JSON.stringify({
    ok: true,
    elapsedMs: report.elapsedMs,
    summary: scenarios.map((s) => ({
      name: s.name,
      frames: s.totalFrames,
      fallbackRate: s.metrics.fallbackRate,
      seamAngVelP95: s.metrics.seamAngVelP95,
      footSlipMean: s.metrics.footSlipMeanCmPerSec,
      footSlipP95: s.metrics.footSlipP95CmPerSec,
      frameP95Ms: s.metrics.frameTimeP95Ms,
      tokenCoverage: s.metrics.tokenCoverage,
      tokenEntropyNorm: s.metrics.tokenEntropyNorm,
    })),
  }, null, 2));
}

main();
