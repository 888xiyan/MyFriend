import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cubicHermiteDecay, quinticEase, SeamResidualBlender } from '../src_vrm/motion/blending.mjs';
import { BONE_NAMES_53 } from '../src_vrm/assets/schema.mjs';
import { quatAngle, rotVecToQuat } from '../src_vrm/motion/quat.mjs';

describe('seam Hermite decay and quintic envelope', () => {
  it('hits Hermite boundary values and clamps outside [0, 1]', () => {
    assert.equal(cubicHermiteDecay(0), 1);
    assert.equal(cubicHermiteDecay(1), 0);
    assert.equal(cubicHermiteDecay(-2), 1);
    assert.equal(cubicHermiteDecay(4), 0);
    assert.ok(cubicHermiteDecay(0.5) > 0 && cubicHermiteDecay(0.5) < 1);
  });

  it('hits quintic ease boundary values with zero end derivatives in spirit', () => {
    assert.equal(quinticEase(0), 0);
    assert.equal(quinticEase(1), 1);
    assert.equal(quinticEase(-1), 0);
    assert.equal(quinticEase(2), 1);
    const mid = quinticEase(0.5);
    assert.ok(Math.abs(mid - 0.5) < 1e-12);
  });

  it('fades a seam residual to the new target', () => {
    const blender = new SeamResidualBlender(4);
    const prev = {
      rootPos: [0.1, 0.9, 0],
      rotations: BONE_NAMES_53.map(() => rotVecToQuat([0.2, 0, 0])),
    };
    const next = {
      rootPos: [0, 0.88, 0],
      rotations: BONE_NAMES_53.map(() => [0, 0, 0, 1]),
    };
    blender.trigger(prev, next);
    const first = blender.apply(next);
    assert.ok(quatAngle(first.rotations[0], prev.rotations[0]) < 1e-6);
    let last = first;
    for (let i = 0; i < 4; i++) last = blender.apply(next);
    assert.ok(quatAngle(last.rotations[0], next.rotations[0]) < 1e-6);
    assert.ok(Math.abs(last.rootPos[1] - next.rootPos[1]) < 1e-9);
  });
});
