import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BONE_NAMES_53, FRAME_DT } from '../src_vrm/assets/schema.mjs';
import { quatAngle, rotVecToQuat } from '../src_vrm/motion/quat.mjs';
import { TangentSpaceSmoother } from '../src_vrm/motion/smoother.mjs';

function pose(angle) {
  return {
    rootPos: [0, 0.88, 0],
    rotations: BONE_NAMES_53.map((_, i) => (i === 7 ? rotVecToQuat([0, 0, angle]) : [0, 0, 0, 1])),
  };
}

describe('tangent-space critically damped smoother', () => {
  it('converges toward a constant target without diverging', () => {
    const smoother = new TangentSpaceSmoother({ torsoFreqHz: 1.2, armFreqHz: 2.8 });
    const start = pose(0);
    const target = pose(0.8);
    smoother.reset(start);
    let prevErr = quatAngle(start.rotations[7], target.rotations[7]);
    let last = start;
    for (let i = 0; i < 80; i++) {
      last = smoother.step(target, FRAME_DT).pose;
      const err = quatAngle(last.rotations[7], target.rotations[7]);
      assert.ok(Number.isFinite(err));
      assert.ok(err <= prevErr + 1e-6, `error grew at step ${i}: ${err} > ${prevErr}`);
      prevErr = err;
      for (const q of last.rotations) {
        assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-6);
      }
    }
    assert.ok(prevErr < 0.05, `smoother did not converge: ${prevErr}`);
  });
});
