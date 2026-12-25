/**
 * 阶段 2 验收：参数量、序列划分、权重维度/哈希校验与训练权重加载。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_SKELETON_HASH, FRAME_DT, createAvatarEngine } from './index.mjs';
import { AR4_PRIOR_SPEC } from './decision/ar4_prior.mjs';
import { BASE_POLICY_SPEC } from './decision/base_policy.mjs';
import { BODY_TRANSITION_SPEC } from './decision/body_transition.mjs';
import { HEADING_MODEL_SPEC, HeadingRidgeModel } from './decision/heading_model.mjs';
import { countMLPParams } from './decision/math_net.mjs';
import { SKILL_SELECTOR_SPEC, SkillSelectorModel } from './decision/skill_selector.mjs';
import { loadDecisionWeights, readWeightFile } from './decision/weight_io.mjs';
import { buildPhase2Dataset } from './training/dataset.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WEIGHT_DIR = resolve(ROOT, 'models/decision');

function main() {
  assert.equal(countMLPParams(BODY_TRANSITION_SPEC.inDim, BODY_TRANSITION_SPEC.hiddenDim, BODY_TRANSITION_SPEC.outDim), 28080);
  assert.equal(countMLPParams(BASE_POLICY_SPEC.inDim, BASE_POLICY_SPEC.hiddenDim, BASE_POLICY_SPEC.outDim), 1103);
  assert.equal(HEADING_MODEL_SPEC.expectedParams, 205);
  assert.equal(AR4_PRIOR_SPEC.expectedParams, 905);
  assert.equal(AR4_PRIOR_SPEC.dim * (AR4_PRIOR_SPEC.order + 1), 905);
  assert.ok(SKILL_SELECTOR_SPEC.clipParams >= 3900 && SKILL_SELECTOR_SPEC.clipParams <= 15000);
  assert.ok(SKILL_SELECTOR_SPEC.cycleParams >= 3900 && SKILL_SELECTOR_SPEC.cycleParams <= 15000);

  const dataset = buildPhase2Dataset({ seed: 13 });
  const trainSet = new Set(dataset.trainIds);
  for (const id of dataset.valIds) {
    assert.equal(trainSet.has(id), false, '训练/验证序列不得交叉');
  }
  assert.equal(dataset.trainIds.length + dataset.valIds.length, dataset.spec.sequenceCount);
  assert.ok(dataset.train.transitions.length > 0 && dataset.val.transitions.length > 0);
  assert.equal(dataset.sequences[0].frames[0].length, 178);

  const loaded = loadDecisionWeights(WEIGHT_DIR);
  assert.equal(loaded.ok, true, `缺少训练权重: ${JSON.stringify(loaded.missing ?? [])}`);
  assert.equal(loaded.weightsMode, 'real');
  assert.equal(loaded.bodyTransition.paramCount, 28080);
  assert.equal(loaded.basePolicy.paramCount, 1103);
  assert.equal(loaded.skillSelector.clipNet.paramCount, SKILL_SELECTOR_SPEC.clipParams);
  assert.equal(loaded.skillSelector.cycleNet.paramCount, SKILL_SELECTOR_SPEC.cycleParams);
  assert.equal(loaded.ar4Prior.weights.length, 181);

  const headingDoc = readWeightFile(join(WEIGHT_DIR, 'heading.json'));
  assert.equal(headingDoc.skeletonHash, EXPECTED_SKELETON_HASH);
  assert.equal(headingDoc.paramCount, 205);
  const heading = new HeadingRidgeModel({ weights: loaded.heading });
  const pred = heading.predict({ prevToken: 1, nextToken: 2, currentYaw: 0.1, yawVelHistory: [0.02] });
  assert.ok(Number.isFinite(pred.relativeAngVel));

  const selector = new SkillSelectorModel({ weights: loaded.skillSelector });
  const chosen = selector.select({
    intent: { actionKey: 'left-挥手', part: 'arm', side: 'left', action: '挥手', height: 'mid', amplitude: 0.9, speed: 1, hold: 0, delay: 0 },
    availableClipIds: ['left-向上举过头部', 'right-向上举过头部', 'left-挥手', 'right-挥手'],
    fallbackKey: 'left-挥手',
  });
  assert.equal(chosen.clipId, 'left-挥手');
  assert.ok(chosen.cycles >= 1 && chosen.cycles <= 4);

  const badDir = mkdtempSync(join(tmpdir(), 'myfriend-bad-weights-'));
  const bad = { ...headingDoc, skeletonHash: 'deadbeefdeadbeef' };
  writeFileSync(join(badDir, 'heading.json'), JSON.stringify(bad));
  writeFileSync(join(badDir, 'body_transition.json'), JSON.stringify(readWeightFile(join(WEIGHT_DIR, 'body_transition.json'))));
  writeFileSync(join(badDir, 'base_policy.json'), JSON.stringify(readWeightFile(join(WEIGHT_DIR, 'base_policy.json'))));
  writeFileSync(join(badDir, 'skill_selector.json'), JSON.stringify(readWeightFile(join(WEIGHT_DIR, 'skill_selector.json'))));
  writeFileSync(join(badDir, 'ar4_prior.json'), JSON.stringify(readWeightFile(join(WEIGHT_DIR, 'ar4_prior.json'))));
  assert.throws(() => loadDecisionWeights(badDir), /skeleton hash mismatch/);

  const engine = createAvatarEngine({ enableRuleFallback: true });
  assert.equal(engine.weightsMode, 'real');
  assert.equal(engine.assetMode, 'real');
  assert.equal(engine.bodyTransition.weights.paramCount, 28080);
  assert.equal(engine.headingModel.paramCount, 205);
  assert.equal(engine.ar4Prior.paramCount, 905);
  for (let i = 0; i < 40; i++) engine.motionController.step(FRAME_DT);
  engine.gateway.close();

  console.log('PHASE2_TEST_OK', {
    weightsMode: engine.weightsMode,
    trainSeq: dataset.trainIds.length,
    valSeq: dataset.valIds.length,
    skillClipParams: SKILL_SELECTOR_SPEC.clipParams,
    skillCycleParams: SKILL_SELECTOR_SPEC.cycleParams,
  });
}

main();
