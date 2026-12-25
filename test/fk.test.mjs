import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BONE_NAMES_53 } from '../src_vrm/assets/schema.mjs';
import { TrajectoryStore } from '../src_vrm/assets/trajectory_store.mjs';
import {
  ConstrainedPoseSolver,
  detectSupportContact,
  verifyHardConstraints,
} from '../src_vrm/motion/constraints.mjs';
import { footSolePosition, forwardKinematics, snapRootToGround } from '../src_vrm/motion/fk.mjs';
import { rotVecToQuat } from '../src_vrm/motion/quat.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)), 'assets/motion');

function restPose(rootY = 0.92) {
  return {
    rootPos: [0, rootY, 0],
    rotations: BONE_NAMES_53.map(() => [0, 0, 0, 1]),
  };
}

describe('dual-foot FK contact and recovery', () => {
  it('computes rest-pose foot soles from hip-to-toe chain', () => {
    const fk = forwardKinematics(restPose());
    const left = footSolePosition(fk, 'left');
    const right = footSolePosition(fk, 'right');
    assert.ok(left[0] > 0);
    assert.ok(right[0] < 0);
    assert.ok(Math.abs(left[1] - 0.05) < 1e-9);
    assert.ok(Math.abs(right[1] - 0.05) < 1e-9);
  });

  it('snaps the support sole onto the ground and reports contact', () => {
    const snapped = snapRootToGround(restPose());
    const contact = detectSupportContact(snapped);
    assert.equal(contact.grounded, true);
    assert.ok(Math.abs(contact.leftHeight - 0.008) < 1e-9);
    assert.ok(Math.abs(contact.rightHeight - 0.008) < 1e-9);
    assert.equal(verifyHardConstraints(snapped).ok, true);
  });

  it('switches support when one FK foot lifts off the ground', () => {
    const planted = snapRootToGround(restPose());
    const lifted = {
      rootPos: [...planted.rootPos],
      rotations: planted.rotations.map((q) => [...q]),
    };
    lifted.rotations[14] = rotVecToQuat([-0.7, 0, 0]);
    const contact = detectSupportContact(lifted);
    assert.ok(contact.leftHeight > contact.rightHeight);
    assert.ok(contact.rightFoot > contact.leftFoot);
    assert.equal(contact.grounded, true);
  });

  it('detects slip from FK foot horizontal speed', () => {
    const a = snapRootToGround(restPose());
    const b = {
      rootPos: [a.rootPos[0] + 0.05, a.rootPos[1], a.rootPos[2]],
      rotations: a.rotations.map((q) => [...q]),
    };
    const contact = detectSupportContact(b, a);
    assert.equal(contact.grounded, true);
    assert.equal(contact.slip, true);
    assert.ok(contact.leftSpeed > 0.03);
  });

  it('recovers or falls back when a pose violates hard constraints', () => {
    const feasible = snapRootToGround(restPose());
    const broken = {
      rootPos: [...feasible.rootPos],
      rotations: feasible.rotations.map((q) => [...q]),
    };
    broken.rotations[23] = [0.4, 0.1, 0.2, 0.3];
    const solver = new ConstrainedPoseSolver({ maxSolverRounds: 4, maxRecoveryRounds: 8 });
    const solved = solver.solve(broken, feasible);
    assert.equal(solved.constraintCheck.ok, true);
    assert.ok(solved.recoveryRounds > 0 || solved.fallbackUsed);
    assert.equal(verifyHardConstraints(solved.pose).ok, true);
  });

  it('keeps authored clips grounded under FK contact', () => {
    const store = new TrajectoryStore();
    store.loadFromDirectorySync(ASSET_DIR);
    const pose = store.sampleLocalClip('right-向上举过头部', 20, 1).pose;
    const contact = detectSupportContact(pose);
    assert.equal(contact.grounded, true);
    assert.equal(verifyHardConstraints(pose).ok, true);
  });
});
