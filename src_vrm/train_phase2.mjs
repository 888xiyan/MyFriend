/**
 * 阶段 2：单一入口复现 5 个决策模型训练，并导出统一权重 JSON。
 *
 * 用法：node src/train_phase2.mjs
 */

import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_CODE_COUNT, EXPECTED_SKELETON_HASH } from './assets/schema.mjs';
import { AR4_PRIOR_SPEC } from './decision/ar4_prior.mjs';
import { BASE_POLICY_SPEC, BasePolicyModel } from './decision/base_policy.mjs';
import { BODY_TRANSITION_SPEC, BodyTransitionModel } from './decision/body_transition.mjs';
import { HEADING_MODEL_SPEC } from './decision/heading_model.mjs';
import {
  classificationMetrics,
  createDeterministicMLP,
  fitRidgeRegression,
  ridgePredict,
  trainClassifierMLP,
} from './decision/math_net.mjs';
import { SKILL_SELECTOR_SPEC, SkillSelectorModel } from './decision/skill_selector.mjs';
import {
  DECISION_WEIGHT_FILES,
  DECISION_WEIGHT_VERSION,
  defaultDecisionWeightDir,
  wrapMLPWeights,
  writeWeightFile,
} from './decision/weight_io.mjs';
import { buildPhase2Dataset } from './training/dataset.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEIGHT_DIR = defaultDecisionWeightDir(ROOT);

function transitionRows(rows) {
  const encoder = new BodyTransitionModel();
  return rows.map((row) => ({ x: encoder.encodeInput(row.prev, row.cur), y: row.next }));
}

function policyRows(rows) {
  const encoder = new BasePolicyModel();
  return rows.map((row) => ({ x: encoder.encodeInput(row), y: row.target }));
}

function skillRows(rows, key) {
  const encoder = new SkillSelectorModel();
  return rows.map((row) => ({
    x: encoder.encodeInput(row),
    y: key === 'clip' ? row.clipIndex : row.cycles - 1,
  }));
}

function headingRmse(goalWeights, velWeights, rows) {
  let yawSq = 0;
  for (const row of rows) {
    const [s, c] = ridgePredict(goalWeights, row.xGoal);
    const predYaw = Math.atan2(s, c);
    let err = predYaw - row.targetYaw;
    err = Math.atan2(Math.sin(err), Math.cos(err));
    yawSq += err * err;
  }
  return Math.sqrt(yawSq / Math.max(1, rows.length));
}

function fitAR4(rows) {
  const dim = AR4_PRIOR_SPEC.dim;
  const weights = [];
  for (let ch = 0; ch < dim; ch++) {
    const features = rows.map((row) => [1, row.history[0][ch], row.history[1][ch], row.history[2][ch], row.history[3][ch]]);
    const targets = rows.map((row) => [row.target[ch]]);
    const fitted = fitRidgeRegression(features, targets, 0.002);
    weights.push(fitted[0]);
  }
  return weights;
}

function evalAR4(weights, rows) {
  let se = 0;
  let persist = 0;
  let n = 0;
  for (const row of rows) {
    for (let ch = 0; ch < AR4_PRIOR_SPEC.dim; ch++) {
      const w = weights[ch];
      const pred = w[0] + w[1] * row.history[0][ch] + w[2] * row.history[1][ch] + w[3] * row.history[2][ch] + w[4] * row.history[3][ch];
      se += (pred - row.target[ch]) ** 2;
      persist += (row.history[0][ch] - row.target[ch]) ** 2;
      n += 1;
    }
  }
  return {
    velocityMse: Number((se / Math.max(1, n)).toFixed(6)),
    persistenceMse: Number((persist / Math.max(1, n)).toFixed(6)),
    yawRmse: Number(Math.sqrt(evalYawMse(weights, rows)).toFixed(6)),
  };
}

function evalYawMse(weights, rows) {
  const w = weights[AR4_PRIOR_SPEC.yawChannel];
  let se = 0;
  for (const row of rows) {
    const hist = [row.history[0][AR4_PRIOR_SPEC.yawChannel], row.history[1][AR4_PRIOR_SPEC.yawChannel], row.history[2][AR4_PRIOR_SPEC.yawChannel], row.history[3][AR4_PRIOR_SPEC.yawChannel]];
    const pred = w[0] + w[1] * hist[0] + w[2] * hist[1] + w[3] * hist[2] + w[4] * hist[3];
    se += (pred - row.target[AR4_PRIOR_SPEC.yawChannel]) ** 2;
  }
  return se / Math.max(1, rows.length);
}

function seamSmoothness(rows, storeClips = 4) {
  let match = 0;
  for (const row of rows) {
    if (row.clipIndex >= 0 && row.clipIndex < storeClips) match += 1;
  }
  return Number((match / Math.max(1, rows.length)).toFixed(4));
}

async function main() {
  const started = Date.now();
  const dataset = buildPhase2Dataset({ seed: 13 });

  const bodyInit = createDeterministicMLP(
    BODY_TRANSITION_SPEC.inDim,
    BODY_TRANSITION_SPEC.hiddenDim,
    BODY_TRANSITION_SPEC.outDim,
    13,
    0.04,
  );
  const bodyTrain = transitionRows(dataset.train.transitions);
  const bodyVal = transitionRows(dataset.val.transitions);
  const bodyFit = trainClassifierMLP(bodyInit, bodyTrain, bodyVal, { epochs: 36, batchSize: 16, lr: 0.004, seed: 13 });

  const policyInit = createDeterministicMLP(
    BASE_POLICY_SPEC.inDim,
    BASE_POLICY_SPEC.hiddenDim,
    BASE_POLICY_SPEC.outDim,
    29,
    0.05,
  );
  const policyFit = trainClassifierMLP(policyInit, policyRows(dataset.train.policies), policyRows(dataset.val.policies), {
    epochs: 50,
    batchSize: 16,
    lr: 0.005,
    seed: 29,
  });

  const skillInit = new SkillSelectorModel({ seed: 71 });
  const clipFit = trainClassifierMLP(skillInit.clipNet, skillRows(dataset.train.skills, 'clip'), skillRows(dataset.val.skills, 'clip'), {
    epochs: 60,
    batchSize: 8,
    lr: 0.006,
    seed: 71,
  });
  const cycleFit = trainClassifierMLP(skillInit.cycleNet, skillRows(dataset.train.skills, 'cycle'), skillRows(dataset.val.skills, 'cycle'), {
    epochs: 60,
    batchSize: 8,
    lr: 0.006,
    seed: 72,
  });

  const goalWeights = fitRidgeRegression(
    dataset.train.headings.map((r) => r.xGoal),
    dataset.train.headings.map((r) => [r.targetSin, r.targetCos]),
    0.05,
  );
  const velFit = fitRidgeRegression(
    dataset.train.headings.map((r) => r.xVel),
    dataset.train.headings.map((r) => [r.relativeAngVel]),
    0.05,
  );
  const velocityWeights = velFit[0];

  const arWeights = fitAR4(dataset.train.arRows);

  writeWeightFile(resolve(WEIGHT_DIR, DECISION_WEIGHT_FILES.bodyTransition), wrapMLPWeights('body_transition', bodyFit.weights));
  writeWeightFile(resolve(WEIGHT_DIR, DECISION_WEIGHT_FILES.basePolicy), wrapMLPWeights('base_policy', policyFit.weights));
  writeWeightFile(resolve(WEIGHT_DIR, DECISION_WEIGHT_FILES.skillSelector), {
    modelType: 'skill_selector',
    version: DECISION_WEIGHT_VERSION,
    inDim: SKILL_SELECTOR_SPEC.inDim,
    hiddenDim: SKILL_SELECTOR_SPEC.clipHiddenDim,
    outDim: SKILL_SELECTOR_SPEC.clipOutDim,
    paramCount: SKILL_SELECTOR_SPEC.expectedParams,
    skeletonHash: EXPECTED_SKELETON_HASH,
    clipNet: {
      inDim: clipFit.weights.inDim,
      hiddenDim: clipFit.weights.hiddenDim,
      outDim: clipFit.weights.outDim,
      paramCount: clipFit.weights.paramCount,
      w1: Array.from(clipFit.weights.w1),
      b1: Array.from(clipFit.weights.b1),
      w2: Array.from(clipFit.weights.w2),
      b2: Array.from(clipFit.weights.b2),
    },
    cycleNet: {
      inDim: cycleFit.weights.inDim,
      hiddenDim: cycleFit.weights.hiddenDim,
      outDim: cycleFit.weights.outDim,
      paramCount: cycleFit.weights.paramCount,
      w1: Array.from(cycleFit.weights.w1),
      b1: Array.from(cycleFit.weights.b1),
      w2: Array.from(cycleFit.weights.w2),
      b2: Array.from(cycleFit.weights.b2),
    },
  });
  writeWeightFile(resolve(WEIGHT_DIR, DECISION_WEIGHT_FILES.heading), {
    modelType: 'heading_ridge',
    version: DECISION_WEIGHT_VERSION,
    inDim: HEADING_MODEL_SPEC.featureDim,
    hiddenDim: 0,
    outDim: 3,
    paramCount: HEADING_MODEL_SPEC.expectedParams,
    skeletonHash: EXPECTED_SKELETON_HASH,
    goalWeights,
    velocityWeights,
  });
  writeWeightFile(resolve(WEIGHT_DIR, DECISION_WEIGHT_FILES.ar4Prior), {
    modelType: 'ar4_prior',
    version: DECISION_WEIGHT_VERSION,
    inDim: AR4_PRIOR_SPEC.order + 1,
    hiddenDim: 0,
    outDim: AR4_PRIOR_SPEC.dim,
    dim: AR4_PRIOR_SPEC.dim,
    lags: AR4_PRIOR_SPEC.order,
    paramCount: AR4_PRIOR_SPEC.expectedParams,
    skeletonHash: EXPECTED_SKELETON_HASH,
    weights: arWeights,
  });

  const clipVal = classificationMetrics(clipFit.weights, skillRows(dataset.val.skills, 'clip'));
  const cycleVal = classificationMetrics(cycleFit.weights, skillRows(dataset.val.skills, 'cycle'));
  const report = {
    at: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    skeletonHash: EXPECTED_SKELETON_HASH,
    dataset: {
      sequenceCount: dataset.spec.sequenceCount,
      trainIds: dataset.trainIds,
      valIds: dataset.valIds,
      split: 'sequence',
      sampleRateHz: 20,
      boneCount: 53,
      frameDim: 178,
    },
    bodyTransition: {
      paramCount: BODY_TRANSITION_SPEC.expectedParams,
      epochs: bodyFit.epochs,
      train: bodyFit.train,
      validation: bodyFit.validation,
      chanceTop1: Number((1 / BASE_CODE_COUNT).toFixed(4)),
    },
    basePolicy: {
      paramCount: BASE_POLICY_SPEC.expectedParams,
      epochs: policyFit.epochs,
      train: policyFit.train,
      validation: policyFit.validation,
    },
    heading: {
      paramCount: HEADING_MODEL_SPEC.expectedParams,
      trainYawRmse: Number(headingRmse(goalWeights, velocityWeights, dataset.train.headings).toFixed(6)),
      validationYawRmse: Number(headingRmse(goalWeights, velocityWeights, dataset.val.headings).toFixed(6)),
    },
    skillSelector: {
      paramCount: SKILL_SELECTOR_SPEC.expectedParams,
      clip: { train: clipFit.train, validation: clipVal, epochs: clipFit.epochs },
      cycle: { train: cycleFit.train, validation: cycleVal, epochs: cycleFit.epochs },
      clipMatchRate: seamSmoothness(dataset.val.skills),
    },
    ar4Prior: {
      paramCount: AR4_PRIOR_SPEC.expectedParams,
      train: evalAR4(arWeights, dataset.train.arRows),
      validation: evalAR4(arWeights, dataset.val.arRows),
    },
    weightDir: 'models/decision',
  };

  await writeFile(resolve(ROOT, 'models/docs/phase2-metrics.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    ok: true,
    elapsedMs: report.elapsedMs,
    bodyValTop1: report.bodyTransition.validation.top1,
    policyValTop1: report.basePolicy.validation.top1,
    headingValYawRmse: report.heading.validationYawRmse,
    skillClipTop1: report.skillSelector.clip.validation.top1,
    skillCycleTop1: report.skillSelector.cycle.validation.top1,
    ar4ValMse: report.ar4Prior.validation.velocityMse,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
