/**
 * 阶段 2/3：20Hz / 53 骨训练数据集。
 * 从 assets/motion 真实轨迹采样，按完整序列划分训练/验证，避免同一条动作的相邻帧泄漏到两侧。
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASE_CODE_COUNT,
  BASE_FRAME_DIM,
  CORE_BONE_INDICES_21,
  FRAME_DT,
  SAMPLE_RATE_HZ,
} from '../assets/schema.mjs';
import { TrajectoryStore } from '../assets/trajectory_store.mjs';
import { AR4_PRIOR_SPEC } from '../decision/ar4_prior.mjs';
import { encodeHeadingFeatures, encodeHeadingVelocityFeatures } from '../decision/heading_model.mjs';
import { encodeIntentVector } from '../decision/intent_encoder.mjs';
import { mulberry32 } from '../decision/math_net.mjs';
import { quatToRotVec } from '../motion/quat.mjs';
import { ALLOWED_ACTION_KEYS } from '../semantic/action_registry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export const DATASET_SPEC = Object.freeze({
  sequenceCount: 40,
  trainSequences: 32,
  framesPerSequence: 160,
  tokensPerSequence: 24,
  headingStride: 5,
});

const ACTION_INTENTS = Object.freeze([
  { actionKey: 'left-向上举过头部', part: 'arm', side: 'left', action: '向上举过头部', height: 'high' },
  { actionKey: 'right-向上举过头部', part: 'arm', side: 'right', action: '向上举过头部', height: 'high' },
  { actionKey: 'left-挥手', part: 'arm', side: 'left', action: '挥手', height: 'mid' },
  { actionKey: 'right-挥手', part: 'arm', side: 'right', action: '挥手', height: 'mid' },
]);

export function poseToFrameVector(pose) {
  const vec = new Float32Array(BASE_FRAME_DIM);
  for (let i = 0; i < pose.rotations.length; i++) {
    const rv = quatToRotVec(pose.rotations[i]);
    vec[i * 3] = rv[0];
    vec[i * 3 + 1] = rv[1];
    vec[i * 3 + 2] = rv[2];
  }
  vec[159] = pose.rootPos[0];
  vec[160] = pose.rootPos[1];
  vec[161] = pose.rootPos[2];
  return vec;
}

export function frameVelocities(prevFrame, curFrame, prevYaw, curYaw) {
  const vel = new Float32Array(AR4_PRIOR_SPEC.dim);
  for (let i = 0; i < BASE_FRAME_DIM; i++) {
    vel[i] = (curFrame[i] - prevFrame[i]) * SAMPLE_RATE_HZ;
  }
  vel[178] = ((curYaw - prevYaw) * SAMPLE_RATE_HZ);
  vel[179] = (curFrame[159] - prevFrame[159]) * SAMPLE_RATE_HZ;
  vel[180] = (curFrame[161] - prevFrame[161]) * SAMPLE_RATE_HZ;
  return vel;
}

export function extractCore126(frameVec, velVec) {
  const feats = new Float32Array(126);
  for (let i = 0; i < CORE_BONE_INDICES_21.length; i++) {
    const bone = CORE_BONE_INDICES_21[i];
    feats[i * 3] = frameVec[bone * 3] ?? 0;
    feats[i * 3 + 1] = frameVec[bone * 3 + 1] ?? 0;
    feats[i * 3 + 2] = frameVec[bone * 3 + 2] ?? 0;
    feats[63 + i * 3] = velVec[bone * 3] ?? 0;
    feats[63 + i * 3 + 1] = velVec[bone * 3 + 1] ?? 0;
    feats[63 + i * 3 + 2] = velVec[bone * 3 + 2] ?? 0;
  }
  return feats;
}

function nextToken(prev, cur, rng) {
  const step = rng() < 0.7 ? 1 : 1 + ((prev + cur) % 3);
  return (cur + step) % BASE_CODE_COUNT;
}

function policyTarget({ lastState, isResting, isSpeaking, activityIntensity }) {
  if (isSpeaking) return 0;
  if (activityIntensity > 0.7) return 14;
  if (isResting) return 1 + (lastState % 13);
  return lastState === 0 ? 0 : 1 + ((lastState + 3) % 13);
}

function skillCycles({ speed, hold }) {
  if (hold >= 2) return 4;
  if (hold >= 1) return 3;
  if (speed >= 1.3) return 1;
  return 2;
}

export function generateSequence(seqId, store, rng) {
  const tokens = new Array(DATASET_SPEC.tokensPerSequence);
  tokens[0] = seqId % BASE_CODE_COUNT;
  tokens[1] = (tokens[0] + 1 + (seqId % 3)) % BASE_CODE_COUNT;
  for (let t = 2; t < tokens.length; t++) tokens[t] = nextToken(tokens[t - 2], tokens[t - 1], rng);

  const frames = [];
  const yaws = [];
  let yaw = ((seqId % 9) - 4) * 0.08;
  for (let f = 0; f < DATASET_SPEC.framesPerSequence; f++) {
    const tokenIdx = Math.min(tokens.length - 1, Math.floor(f / 8));
    const pose = store.sampleBaseCode(tokens[tokenIdx], f % 80);
    const frame = poseToFrameVector(pose);
    const prevToken = tokens[Math.max(0, tokenIdx - 1)];
    const omega = Math.sin((tokens[tokenIdx] - prevToken) * 0.37) * 0.18 + Math.sin(f * 0.11 + seqId) * 0.04;
    yaw += omega * FRAME_DT;
    frame[5 * 3 + 1] += yaw * 0.15;
    frames.push(frame);
    yaws.push(yaw);
  }

  const velocities = [new Float32Array(AR4_PRIOR_SPEC.dim)];
  for (let f = 1; f < frames.length; f++) {
    velocities.push(frameVelocities(frames[f - 1], frames[f], yaws[f - 1], yaws[f]));
  }

  const transitions = [];
  for (let t = 2; t < tokens.length; t++) {
    transitions.push({ prev: tokens[t - 2], cur: tokens[t - 1], next: tokens[t] });
  }

  const headings = [];
  for (let f = 0; f + DATASET_SPEC.headingStride < frames.length; f += DATASET_SPEC.headingStride) {
    const tokenIdx = Math.min(tokens.length - 1, Math.floor(f / 8));
    const prevToken = tokens[Math.max(0, tokenIdx - 1)];
    const curToken = tokens[tokenIdx];
    const yawVel = velocities[f][178] ?? 0;
    const targetYaw = yaws[f + DATASET_SPEC.headingStride];
    headings.push({
      xGoal: encodeHeadingFeatures({ prevToken, nextToken: curToken, currentYaw: yaws[f], yawVel }),
      xVel: encodeHeadingVelocityFeatures({ prevToken, nextToken: curToken, currentYaw: yaws[f], yawVel }),
      targetSin: Math.sin(targetYaw),
      targetCos: Math.cos(targetYaw),
      targetYaw,
      relativeAngVel: (targetYaw - yaws[f]) / 0.25,
      currentYaw: yaws[f],
    });
  }

  const policies = [];
  for (let t = 1; t < tokens.length; t++) {
    const isResting = seqId % 5 === 0;
    const isSpeaking = seqId % 5 === 1;
    const activityIntensity = seqId % 5 === 2 ? 0.85 : 0.25 + (seqId % 7) * 0.05;
    const lastState = isResting ? 1 + (t % 13) : isSpeaking ? 0 : t % 15;
    policies.push({
      lastState,
      isResting,
      isSpeaking,
      activityIntensity,
      target: policyTarget({ lastState, isResting, isSpeaking, activityIntensity }),
    });
  }

  const skills = [];
  for (let i = 0; i < ACTION_INTENTS.length; i++) {
    const base = ACTION_INTENTS[i];
    const speed = 0.6 + ((seqId + i) % 8) * 0.15;
    const hold = (seqId + i) % 4 === 0 ? 2.2 : (seqId + i) % 3 === 0 ? 1.2 : 0;
    const amplitude = 0.7 + ((seqId + i) % 5) * 0.08;
    const intent = { ...base, amplitude, speed, hold, delay: 0 };
    const frameIdx = Math.min(frames.length - 1, 10 + i * 20);
    skills.push({
      intent,
      expression: seqId % 2 === 0 ? 'happy' : 'neutral',
      intentVector: encodeIntentVector({ intent, expression: seqId % 2 === 0 ? 'happy' : 'neutral' }),
      coreFeatures126: extractCore126(frames[frameIdx], velocities[frameIdx]),
      clipIndex: ALLOWED_ACTION_KEYS.indexOf(base.actionKey),
      cycles: skillCycles({ speed, hold }),
    });
  }

  const arRows = [];
  for (let f = AR4_PRIOR_SPEC.order; f < velocities.length; f++) {
    arRows.push({
      history: [velocities[f - 1], velocities[f - 2], velocities[f - 3], velocities[f - 4]],
      target: velocities[f],
    });
  }

  return { id: seqId, tokens, frames, yaws, velocities, transitions, headings, policies, skills, arRows };
}

export function loadTrainingTrajectoryStore({ assetDir = resolve(ROOT, 'assets/motion') } = {}) {
  const store = new TrajectoryStore();
  const loaded = store.loadFromDirectorySync(assetDir);
  if (!loaded || store.assetMode !== 'real') {
    throw new Error(`real motion assets required for training: ${assetDir}`);
  }
  return store;
}

export function buildPhase2Dataset({ seed = 13, assetDir } = {}) {
  const store = loadTrainingTrajectoryStore({ assetDir });
  const rng = mulberry32(seed);
  const sequences = [];
  for (let i = 0; i < DATASET_SPEC.sequenceCount; i++) {
    sequences.push(generateSequence(i, store, rng));
  }
  const trainSeq = sequences.slice(0, DATASET_SPEC.trainSequences);
  const valSeq = sequences.slice(DATASET_SPEC.trainSequences);
  const collect = (list, key) => list.flatMap((seq) => seq[key]);
  return {
    spec: DATASET_SPEC,
    sequences,
    trainIds: trainSeq.map((s) => s.id),
    valIds: valSeq.map((s) => s.id),
    train: {
      transitions: collect(trainSeq, 'transitions'),
      headings: collect(trainSeq, 'headings'),
      policies: collect(trainSeq, 'policies'),
      skills: collect(trainSeq, 'skills'),
      arRows: collect(trainSeq, 'arRows'),
    },
    val: {
      transitions: collect(valSeq, 'transitions'),
      headings: collect(valSeq, 'headings'),
      policies: collect(valSeq, 'policies'),
      skills: collect(valSeq, 'skills'),
      arRows: collect(valSeq, 'arRows'),
    },
  };
}
