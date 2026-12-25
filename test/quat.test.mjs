import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  quatAngle,
  quatApplyRotVec,
  quatLogDiff,
  quatMul,
  quatNormalize,
  quatSlerp,
  quatToRotVec,
  rotVecToQuat,
} from '../src_vrm/motion/quat.mjs';

describe('quaternion algebra', () => {
  it('normalizes to unit length', () => {
    const q = quatNormalize([2, 0, 0, 2]);
    assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-12);
  });

  it('multiplies identity as a no-op', () => {
    const q = rotVecToQuat([0.2, -0.1, 0.3]);
    const out = quatMul(q, [0, 0, 0, 1]);
    assert.ok(quatAngle(q, out) < 1e-6);
  });

  it('round-trips log/exp for moderate rotations', () => {
    const rv = [0.31, -0.22, 0.17];
    const q = rotVecToQuat(rv);
    const back = quatToRotVec(q);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i] - rv[i]) < 1e-9);
    const again = quatApplyRotVec([0, 0, 0, 1], back);
    assert.ok(quatAngle(q, again) < 1e-9);
  });

  it('slerps endpoints and stays on the geodesic', () => {
    const a = rotVecToQuat([0.4, 0, 0]);
    const b = rotVecToQuat([0, 0.5, 0]);
    assert.ok(quatAngle(quatSlerp(a, b, 0), a) < 1e-6);
    assert.ok(quatAngle(quatSlerp(a, b, 1), b) < 1e-6);
    const mid = quatSlerp(a, b, 0.5);
    const d0 = quatAngle(a, mid);
    const d1 = quatAngle(mid, b);
    const total = quatAngle(a, b);
    assert.ok(Math.abs(d0 + d1 - total) < 1e-6);
  });

  it('reports geodesic angle and tangent log difference', () => {
    const a = rotVecToQuat([0.2, 0, 0]);
    const b = rotVecToQuat([0.5, 0, 0]);
    assert.ok(Math.abs(quatAngle(a, b) - 0.3) < 1e-6);
    const diff = quatLogDiff(a, b);
    assert.ok(Math.abs(diff[0] - 0.3) < 1e-6);
  });
});
