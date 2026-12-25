import test from 'node:test';
import assert from 'node:assert/strict';
import { ExpressionMixer } from '../src_vrm/presentation/expression_mixer.mjs';
import { applyFrameToVRM } from '../src_vrm/presentation/vrm_adapter.mjs';

test('ExpressionMixer smoothly transitions expressions within 0.2~0.4s tau', () => {
  const mixer = new ExpressionMixer({ smoothTauSec: 0.26, lingerMs: 400, rng: () => 0.5 });
  mixer.setExpression('happy');

  const first = mixer.step(0.05, { isSpeaking: true });
  assert.ok(first.weights.happy > 0.05 && first.weights.happy < 0.4);
  assert.ok(first.va[0] > 0);

  let latest = first;
  for (let i = 0; i < 30; i++) latest = mixer.step(0.05, { isSpeaking: true });
  assert.ok(latest.weights.happy > 0.85);
});

test('ExpressionMixer triggers natural blink and subtle gaze drift', () => {
  const mixer = new ExpressionMixer({ smoothTauSec: 0.25, rng: () => 0.1 });
  let sawBlink = false;
  let sawGaze = false;
  for (let i = 0; i < 120; i++) {
    const out = mixer.step(0.05, { isSpeaking: false });
    if (out.weights.blink > 0.4) sawBlink = true;
    if (Math.abs(out.gaze.yaw) > 0.001 || Math.abs(out.gaze.pitch) > 0.001) sawGaze = true;
  }
  assert.equal(sawBlink, true);
  assert.equal(sawGaze, true);
});

test('ExpressionMixer lingers after speech ends then drifts back to baseExpression', () => {
  const mixer = new ExpressionMixer({ smoothTauSec: 0.2, lingerMs: 300, rng: () => 0.5 });
  mixer.setExpression('happy');
  for (let i = 0; i < 15; i++) mixer.step(0.05, { isSpeaking: true });

  // Immediately after speech ends, still lingering on happy
  const duringLinger = mixer.step(0.1, { isSpeaking: false });
  assert.equal(duringLinger.expression, 'happy');

  // After linger expires, drifts back to neutral base
  let after = duringLinger;
  for (let i = 0; i < 10; i++) after = mixer.step(0.1, { isSpeaking: false });
  assert.equal(after.expression, 'neutral');
});

test('applyFrameToVRM writes optional eye gaze micro-saccade', () => {
  const leftEye = { rotation: { x: 0, y: 0 } };
  const rightEye = { rotation: { x: 0, y: 0 } };
  const vrm = {
    humanoid: {
      getNormalizedBoneNode(name) {
        if (name === 'leftEye') return leftEye;
        if (name === 'rightEye') return rightEye;
        return null;
      },
    },
  };
  applyFrameToVRM(vrm, {
    pose: { rootPos: [0, 0.92, 0], rotations: [] },
    gaze: { yaw: 0.03, pitch: -0.02 },
  });
  assert.equal(leftEye.rotation.y, 0.03);
  assert.equal(rightEye.rotation.x, -0.02);
});
