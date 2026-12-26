import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  blendArmIKResidual,
  buildFingerGripRotations,
  computeJumpCatchResidual,
  loadActorIKProfile,
  solveTwoBoneArmIK,
} from '../src_vrm/motion/arm_ik.mjs';

test('loadActorIKProfile loads actors/default/1.0.0/ik/profile.json and supports custom actor proportions', () => {
  const profile = loadActorIKProfile(resolve('actors/default/1.0.0'));
  assert.equal(profile.actor_id, 'default');
  assert.equal(profile.arm_lengths.upper, 0.248);
  assert.equal(profile.max_jump_height_m, 0.35);
  assert.ok(profile.grip_presets.ball);

  // Longer-armed actor can reach farther with the same IK solver
  const shortArm = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.16, 1.30, 0],
    targetWorldPos: [-0.16, 1.30, -0.52],
    ikProfile: profile,
  });
  const longProfile = { ...profile, arm_lengths: { upper: 0.34, lower: 0.30 } };
  const longArm = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.16, 1.30, 0],
    targetWorldPos: [-0.16, 1.30, -0.52],
    ikProfile: longProfile,
  });
  assert.equal(shortArm.reachable, false);
  assert.equal(longArm.reachable, true);

  // Custom grip preset from actor profile
  const ballGrip = buildFingerGripRotations('right', 'ball', { ikProfile: profile });
  assert.equal(Object.keys(ballGrip).length, 15);
});

test('computeJumpCatchResidual produces crouch -> airborne -> land without exceeding max_jump_height_m', () => {
  const profile = loadActorIKProfile(resolve('actors/default/1.0.0'));
  const crouch = computeJumpCatchResidual({ tNorm: 0.11, targetHeight: 0.6, ikProfile: profile });
  const peak = computeJumpCatchResidual({ tNorm: 0.5, targetHeight: 0.6, ikProfile: profile });
  const land = computeJumpCatchResidual({ tNorm: 0.89, targetHeight: 0.6, ikProfile: profile });

  assert.equal(crouch.phase, 'crouch');
  assert.ok(crouch.rootYDelta < 0);
  assert.equal(peak.phase, 'airborne');
  assert.ok(peak.rootYDelta > 0.3 && peak.rootYDelta <= profile.max_jump_height_m + 1e-6);
  assert.equal(land.phase, 'land');
  assert.ok(land.kneeBendRad > 0);
});

test('blendArmIKResidual overlays IK onto base pose without replacing unrelated bones', () => {
  const basePose = {
    rootPos: [0, 0.92, 0],
    rotations: Array.from({ length: 53 }, () => [0, 0, 0, 1]),
  };
  basePose.rotations[1] = [0.05, 0, 0, Math.sqrt(1 - 0.0025)]; // spine

  const ik = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.16, 1.30, 0],
    targetWorldPos: [-0.25, 1.45, -0.25],
  });
  const blended = blendArmIKResidual(basePose, ik, 0.7);
  // Spine untouched
  assert.deepEqual(blended.rotations[1], basePose.rotations[1]);
  // Right upper arm blended
  assert.notDeepEqual(blended.rotations[11], basePose.rotations[11]);
});
