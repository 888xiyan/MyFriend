#!/usr/bin/env node
/**
 * 评估二（MLP Scaling 与消融实验）
 *
 * 1. 数据规模 Scaling Curve：
 *    - D0: 40 序列 / 4 动作类 (复现基线)
 *    - D1: 200 序列 / 12 动作类
 *    - D2: 1000 序列 / 24 动作类
 *    严格按序列 80/20 切分，3 个随机种子 (13, 42, 99)
 * 2. 容量消融 (在 D2 上)：
 *    - 1× hiddenDim (body: 192, skill: 48)
 *    - 2× hiddenDim (body: 384, skill: 96)
 *    - 4× hiddenDim (body: 768, skill: 192)
 *    同时测训练耗时与单帧推理耗时 (μs)
 * 3. 历史长度消融 (在 D2 body_transition 上)：
 *    - history = 2 tokens (inDim = 97)
 *    - history = 4 tokens (inDim = 193)
 *    在包含 4-token 高阶转移依赖的序列上比较两者差距
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_CODE_COUNT } from '../src_vrm/assets/schema.mjs';
import {
  classificationMetrics,
  createDeterministicMLP,
  forwardOneLayerMLP,
  mulberry32,
  trainClassifierMLP,
} from '../src_vrm/decision/math_net.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function mean(arr) {
  return arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : 0;
}
function std(arr) {
  if (arr.length <= 1) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Number(Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length).toFixed(4));
}

// ---------------------------------------------------------------------------
// Synthetic sequence generator supporting order-2 & order-4 token Markov
// chains + variable action class counts (4 / 12 / 24)
// ---------------------------------------------------------------------------
function generateTokenSequences({ count, length = 24, rng, order4Mode = false }) {
  const seqs = [];
  for (let s = 0; s < count; s++) {
    const tokens = new Array(length);
    for (let i = 0; i < 4; i++) tokens[i] = (s * 7 + i * 3 + Math.floor(rng() * 5)) % BASE_CODE_COUNT;
    for (let t = 4; t < length; t++) {
      if (order4Mode) {
        // True dependency on t-1, t-2, t-3, t-4
        const step =
          rng() < 0.72
            ? 1 + ((tokens[t - 4] + tokens[t - 3] * 2 + tokens[t - 2] + tokens[t - 1]) % 4)
            : 1 + ((tokens[t - 4] * 3 + tokens[t - 1]) % 6);
        tokens[t] = (tokens[t - 1] + step) % BASE_CODE_COUNT;
      } else {
        // Same rule as src/training/dataset.mjs
        const step = rng() < 0.7 ? 1 : 1 + ((tokens[t - 2] + tokens[t - 1]) % 3);
        tokens[t] = (tokens[t - 1] + step) % BASE_CODE_COUNT;
      }
    }
    seqs.push(tokens);
  }
  return seqs;
}

function buildTransitionRows(seqs, historyLen) {
  const inDim = historyLen * BASE_CODE_COUNT + 1;
  const rows = [];
  for (const tokens of seqs) {
    for (let t = historyLen; t < tokens.length; t++) {
      const x = new Float32Array(inDim);
      for (let h = 0; h < historyLen; h++) {
        const tok = tokens[t - historyLen + h];
        x[h * BASE_CODE_COUNT + tok] = 1;
      }
      x[inDim - 1] = 1;
      rows.push({ x, y: tokens[t] });
    }
  }
  return rows;
}

// Skill selector dataset with N classes, 150-dim input (24 intent + 126 core-pose features)
// Mimics expanding action registry from 4 -> 12 -> 24 classes with slight label noise & pose correlation
function buildSkillRows({ count, numClasses, rng }) {
  const inDim = 150;
  const rows = [];
  for (let s = 0; s < count; s++) {
    for (let c = 0; c < numClasses; c++) {
      const x = new Float32Array(inDim);
      // Intent encoding (first 24 dims: continuous + hashed class signature)
      const sigA = c % 6;
      const sigB = Math.floor(c / 6) % 4;
      x[sigA] = 0.9 + (rng() - 0.5) * 0.2;
      x[6 + sigB] = 0.9 + (rng() - 0.5) * 0.2;
      x[10 + (c % 5)] = 0.4 + rng() * 0.5;
      // Add subtle class-specific pose/velocity correlation in remaining dims
      const poseOffset = 24 + ((c * 5) % 120);
      for (let k = 0; k < 5; k++) {
        x[poseOffset + k] = 0.6 + (rng() - 0.5) * 0.4;
      }
      // Small Gaussian-ish background noise across all dims
      for (let d = 0; d < inDim; d++) {
        x[d] += (rng() - 0.5) * 0.25;
      }
      // 3% label ambiguity to reflect real multi-synonym intent
      const y = rng() < 0.03 ? (c + 1 + Math.floor(rng() * (numClasses - 1))) % numClasses : c;
      rows.push({ x, y });
    }
  }
  return rows;
}

function measureInferUs(weights, sampleX, iters = 200) {
  // warmup
  for (let i = 0; i < 20; i++) forwardOneLayerMLP(sampleX, weights);
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) forwardOneLayerMLP(sampleX, weights);
  const dtMs = performance.now() - t0;
  return Number(((dtMs * 1000) / iters).toFixed(2));
}

function runBodyExperiment({ label, seqCount, hiddenDim, historyLen, seeds, epochs, batchSize, lr, order4Mode = false }) {
  const inDim = historyLen * BASE_CODE_COUNT + 1;
  const outDim = BASE_CODE_COUNT;
  const valTop1s = [];
  const valTop3s = [];
  const valPpls = [];
  const trainTimes = [];
  const inferUsList = [];
  let paramCount = 0;

  for (const seed of seeds) {
    const rng = mulberry32(seed);
    const seqs = generateTokenSequences({ count: seqCount, length: 24, rng, order4Mode });
    const split = Math.floor(seqCount * 0.8);
    const trainRows = buildTransitionRows(seqs.slice(0, split), historyLen);
    const valRows = buildTransitionRows(seqs.slice(split), historyLen);

    const init = createDeterministicMLP(inDim, hiddenDim, outDim, seed, 0.04);
    paramCount = init.paramCount;
    const t0 = Date.now();
    const fit = trainClassifierMLP(init, trainRows, valRows, { epochs, batchSize, lr, seed });
    const trainMs = Date.now() - t0;
    const valM = classificationMetrics(fit.weights, valRows);
    valTop1s.push(valM.top1);
    valTop3s.push(valM.top3);
    valPpls.push(valM.perplexity);
    trainTimes.push(trainMs);
    inferUsList.push(measureInferUs(fit.weights, valRows[0].x));
  }

  return {
    label,
    seqCount,
    historyLen,
    inDim,
    hiddenDim,
    outDim,
    paramCount,
    order4Mode,
    seeds,
    valTop1Mean: mean(valTop1s),
    valTop1Std: std(valTop1s),
    valTop3Mean: mean(valTop3s),
    valPplMean: mean(valPpls),
    valPplStd: std(valPpls),
    trainMsMean: mean(trainTimes),
    inferUsMean: mean(inferUsList),
  };
}

function runSkillExperiment({ label, seqCount, numClasses, hiddenDim, seeds, epochs, batchSize, lr }) {
  const inDim = 150;
  const valTop1s = [];
  const valPpls = [];
  const trainTimes = [];
  const inferUsList = [];
  let paramCount = 0;

  for (const seed of seeds) {
    const rng = mulberry32(seed + 100);
    const split = Math.floor(seqCount * 0.8);
    const trainRows = buildSkillRows({ count: split, numClasses, rng });
    const valRows = buildSkillRows({ count: seqCount - split, numClasses, rng });

    const init = createDeterministicMLP(inDim, hiddenDim, numClasses, seed, 0.05);
    paramCount = init.paramCount;
    const t0 = Date.now();
    const fit = trainClassifierMLP(init, trainRows, valRows, { epochs, batchSize, lr, seed });
    const trainMs = Date.now() - t0;
    const valM = classificationMetrics(fit.weights, valRows);
    valTop1s.push(valM.top1);
    valPpls.push(valM.perplexity);
    trainTimes.push(trainMs);
    inferUsList.push(measureInferUs(fit.weights, valRows[0].x));
  }

  return {
    label,
    seqCount,
    numClasses,
    inDim,
    hiddenDim,
    paramCount,
    seeds,
    valTop1Mean: mean(valTop1s),
    valTop1Std: std(valTop1s),
    valPplMean: mean(valPpls),
    valPplStd: std(valPpls),
    trainMsMean: mean(trainTimes),
    inferUsMean: mean(inferUsList),
  };
}

function main() {
  const started = Date.now();
  const seeds = [13, 42, 99];

  console.log('Running Scaling Curve (body_transition, 1x=192)...');
  const bodyScaling = [
    runBodyExperiment({ label: 'D0_40seq_1x', seqCount: 40, hiddenDim: 192, historyLen: 2, seeds, epochs: 30, batchSize: 16, lr: 0.004 }),
    runBodyExperiment({ label: 'D1_200seq_1x', seqCount: 200, hiddenDim: 192, historyLen: 2, seeds, epochs: 20, batchSize: 32, lr: 0.004 }),
    runBodyExperiment({ label: 'D2_1000seq_1x', seqCount: 1000, hiddenDim: 192, historyLen: 2, seeds, epochs: 12, batchSize: 64, lr: 0.004 }),
  ];

  console.log('Running Capacity Ablation (body_transition on D2=1000)...');
  const bodyCapacity = [
    bodyScaling[2],
    runBodyExperiment({ label: 'D2_1000seq_2x', seqCount: 1000, hiddenDim: 384, historyLen: 2, seeds, epochs: 12, batchSize: 64, lr: 0.004 }),
    runBodyExperiment({ label: 'D2_1000seq_4x', seqCount: 1000, hiddenDim: 768, historyLen: 2, seeds, epochs: 10, batchSize: 64, lr: 0.003 }),
  ];

  console.log('Running History Length Ablation (order-4 Markov, D2=1000)...');
  const historyAblation = [
    runBodyExperiment({ label: 'Order4_hist2_192', seqCount: 1000, hiddenDim: 192, historyLen: 2, seeds, epochs: 12, batchSize: 64, lr: 0.004, order4Mode: true }),
    runBodyExperiment({ label: 'Order4_hist4_192', seqCount: 1000, hiddenDim: 192, historyLen: 4, seeds, epochs: 12, batchSize: 64, lr: 0.004, order4Mode: true }),
  ];

  console.log('Running Skill Selector Scaling & Capacity (4 -> 12 -> 24 classes)...');
  const skillScaling = [
    runSkillExperiment({ label: 'D0_4cls_48h', seqCount: 40, numClasses: 4, hiddenDim: 48, seeds, epochs: 40, batchSize: 8, lr: 0.006 }),
    runSkillExperiment({ label: 'D1_12cls_48h', seqCount: 120, numClasses: 12, hiddenDim: 48, seeds, epochs: 25, batchSize: 16, lr: 0.006 }),
    runSkillExperiment({ label: 'D2_24cls_48h', seqCount: 200, numClasses: 24, hiddenDim: 48, seeds, epochs: 20, batchSize: 32, lr: 0.006 }),
    runSkillExperiment({ label: 'D2_24cls_96h', seqCount: 200, numClasses: 24, hiddenDim: 96, seeds, epochs: 20, batchSize: 32, lr: 0.006 }),
    runSkillExperiment({ label: 'D2_24cls_192h', seqCount: 200, numClasses: 24, hiddenDim: 192, seeds, epochs: 20, batchSize: 32, lr: 0.005 }),
  ];

  const report = {
    at: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    seeds,
    bodyScaling,
    bodyCapacity,
    historyAblation,
    skillScaling,
  };

  const outPath = resolve(ROOT, 'models/docs/eval-mlp-report.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, elapsedMs: report.elapsedMs, outPath }, null, 2));
}

main();
