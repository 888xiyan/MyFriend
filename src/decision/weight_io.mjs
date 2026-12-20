/**
 * 第 4 层：动作决策层 — 统一权重 JSON 读写与维度 / 骨架哈希硬校验。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { EXPECTED_SKELETON_HASH } from '../assets/schema.mjs';
import { AR4_PRIOR_SPEC } from './ar4_prior.mjs';
import { BASE_POLICY_SPEC } from './base_policy.mjs';
import { BODY_TRANSITION_SPEC } from './body_transition.mjs';
import { HEADING_MODEL_SPEC } from './heading_model.mjs';
import { countMLPParams, deserializeMLP, serializeMLP } from './math_net.mjs';
import { SKILL_SELECTOR_SPEC } from './skill_selector.mjs';

export const DECISION_WEIGHT_VERSION = 1;

export const DECISION_WEIGHT_FILES = Object.freeze({
  bodyTransition: 'body_transition.json',
  heading: 'heading.json',
  basePolicy: 'base_policy.json',
  skillSelector: 'skill_selector.json',
  ar4Prior: 'ar4_prior.json',
});

function assertMeta(doc, expected) {
  if (!doc || typeof doc !== 'object') throw new Error('weight file must be an object');
  if (doc.version !== DECISION_WEIGHT_VERSION) {
    throw new Error(`weight version mismatch: expected ${DECISION_WEIGHT_VERSION}, got ${doc.version}`);
  }
  if (doc.modelType !== expected.modelType) {
    throw new Error(`modelType mismatch: expected ${expected.modelType}, got ${doc.modelType}`);
  }
  if (doc.skeletonHash !== EXPECTED_SKELETON_HASH) {
    throw new Error(`skeleton hash mismatch: expected ${EXPECTED_SKELETON_HASH}, got ${doc.skeletonHash}`);
  }
  if (doc.paramCount !== expected.paramCount) {
    throw new Error(`paramCount mismatch: expected ${expected.paramCount}, got ${doc.paramCount}`);
  }
  for (const key of ['inDim', 'hiddenDim', 'outDim']) {
    if (expected[key] !== undefined && doc[key] !== expected[key]) {
      throw new Error(`${key} mismatch: expected ${expected[key]}, got ${doc[key]}`);
    }
  }
}

export function wrapMLPWeights(modelType, layer, extra = {}) {
  return {
    modelType,
    version: DECISION_WEIGHT_VERSION,
    inDim: layer.inDim,
    hiddenDim: layer.hiddenDim,
    outDim: layer.outDim,
    paramCount: layer.paramCount ?? countMLPParams(layer.inDim, layer.hiddenDim, layer.outDim),
    skeletonHash: EXPECTED_SKELETON_HASH,
    weights: serializeMLP(layer),
    ...extra,
  };
}

export function loadMLPWeights(doc, expected) {
  assertMeta(doc, expected);
  const layer = deserializeMLP({
    inDim: doc.inDim,
    hiddenDim: doc.hiddenDim,
    outDim: doc.outDim,
    ...doc.weights,
  });
  if (layer.paramCount !== expected.paramCount) {
    throw new Error(`loaded MLP paramCount ${layer.paramCount} != ${expected.paramCount}`);
  }
  return layer;
}

export function writeWeightFile(filePath, doc) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(doc)}\n`);
}

export function readWeightFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function defaultDecisionWeightDir(rootDir) {
  return resolve(rootDir, 'models/decision');
}

export function loadDecisionWeights(weightDir) {
  const files = {
    bodyTransition: resolve(weightDir, DECISION_WEIGHT_FILES.bodyTransition),
    heading: resolve(weightDir, DECISION_WEIGHT_FILES.heading),
    basePolicy: resolve(weightDir, DECISION_WEIGHT_FILES.basePolicy),
    skillSelector: resolve(weightDir, DECISION_WEIGHT_FILES.skillSelector),
    ar4Prior: resolve(weightDir, DECISION_WEIGHT_FILES.ar4Prior),
  };
  const missing = Object.values(files).filter((p) => !existsSync(p));
  if (missing.length > 0) {
    return { ok: false, missing, weightsMode: 'fallback' };
  }

  const bodyDoc = readWeightFile(files.bodyTransition);
  const headingDoc = readWeightFile(files.heading);
  const policyDoc = readWeightFile(files.basePolicy);
  const skillDoc = readWeightFile(files.skillSelector);
  const ar4Doc = readWeightFile(files.ar4Prior);

  const bodyTransition = loadMLPWeights(bodyDoc, {
    modelType: 'body_transition',
    inDim: BODY_TRANSITION_SPEC.inDim,
    hiddenDim: BODY_TRANSITION_SPEC.hiddenDim,
    outDim: BODY_TRANSITION_SPEC.outDim,
    paramCount: BODY_TRANSITION_SPEC.expectedParams,
  });
  const basePolicy = loadMLPWeights(policyDoc, {
    modelType: 'base_policy',
    inDim: BASE_POLICY_SPEC.inDim,
    hiddenDim: BASE_POLICY_SPEC.hiddenDim,
    outDim: BASE_POLICY_SPEC.outDim,
    paramCount: BASE_POLICY_SPEC.expectedParams,
  });

  assertMeta(headingDoc, {
    modelType: 'heading_ridge',
    paramCount: HEADING_MODEL_SPEC.expectedParams,
  });
  if (!Array.isArray(headingDoc.goalWeights) || headingDoc.goalWeights.length !== 2) {
    throw new Error('heading goalWeights must be 2 x 100');
  }
  if (headingDoc.goalWeights.some((row) => row.length !== HEADING_MODEL_SPEC.featureDim)) {
    throw new Error('heading goalWeights feature dim mismatch');
  }
  if (!Array.isArray(headingDoc.velocityWeights) || headingDoc.velocityWeights.length !== 5) {
    throw new Error('heading velocityWeights must have length 5');
  }

  assertMeta(skillDoc, {
    modelType: 'skill_selector',
    paramCount: SKILL_SELECTOR_SPEC.expectedParams,
  });
  const clipNet = deserializeMLP(skillDoc.clipNet);
  const cycleNet = deserializeMLP(skillDoc.cycleNet);
  if (clipNet.paramCount !== SKILL_SELECTOR_SPEC.clipParams || cycleNet.paramCount !== SKILL_SELECTOR_SPEC.cycleParams) {
    throw new Error('skill selector subnet paramCount mismatch');
  }

  assertMeta(ar4Doc, {
    modelType: 'ar4_prior',
    paramCount: AR4_PRIOR_SPEC.expectedParams,
  });
  if (ar4Doc.dim !== AR4_PRIOR_SPEC.dim || ar4Doc.lags !== AR4_PRIOR_SPEC.order) {
    throw new Error('AR(4) dim/lags mismatch');
  }
  if (!Array.isArray(ar4Doc.weights) || ar4Doc.weights.length !== AR4_PRIOR_SPEC.dim) {
    throw new Error('AR(4) weights channel count mismatch');
  }

  return {
    ok: true,
    weightsMode: 'real',
    bodyTransition,
    heading: {
      goalWeights: headingDoc.goalWeights,
      velocityWeights: headingDoc.velocityWeights,
    },
    basePolicy,
    skillSelector: { clipNet, cycleNet },
    ar4Prior: { weights: ar4Doc.weights, dim: ar4Doc.dim, lags: ar4Doc.lags },
  };
}
