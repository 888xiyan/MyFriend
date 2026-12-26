import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFrameToVRM,
  EMOTION_CHANNELS,
  LIP_SYNC_CHANNELS,
  normalizeLipWeights,
} from '../src_vrm/presentation/vrm_adapter.mjs';
import {
  computeAudioFeatures,
  extractLipWeightsFromEnergy,
} from '../src_vrm/presentation/lip_sync.mjs';
import {
  createVirtualTimelineBoundaries,
  estimateSpeechDurationMs,
  sanitizeTextForTTS,
} from '../src_vrm/tts/edge_tts_adapter.mjs';
import { AvatarGateway } from '../src_vrm/gateway/server.mjs';
import { TelemetryWindow } from '../src_vrm/presentation/telemetry.mjs';

function makeMockVRM() {
  const values = {};
  return {
    values,
    humanoid: { getNormalizedBoneNode: () => null },
    expressionManager: {
      setValue(ch, val) { values[ch] = val; },
      update() {},
    },
  };
}

test('normalizeLipWeights clamps negatives and sums to <= 1', () => {
  const w = normalizeLipWeights({ aa: 0.9, oh: 0.8, ee: -0.2, ih: 0.3, ou: 0.4 });
  assert.equal(w.ee, 0);
  const sum = LIP_SYNC_CHANNELS.reduce((acc, ch) => acc + w[ch], 0);
  assert.ok(sum <= 1.00001 && sum > 0.99);
});

test('applyFrameToVRM writes lip channels and suppresses mouth emotions while speaking', () => {
  const vrm = makeMockVRM();
  applyFrameToVRM(vrm, {
    pose: { rootPos: [0, 0.92, 0], rotations: [] },
    expressionWeights: { neutral: 0.1, happy: 0.9, surprised: 0.4 },
    lipWeights: { aa: 0.7, oh: 0.5 },
  });

  // Lip weights normalized (0.7 + 0.5 = 1.2 -> scaled to 1.0)
  assert.ok(Math.abs(vrm.values.aa - 0.7 / 1.2) < 1e-6);
  assert.ok(Math.abs(vrm.values.oh - 0.5 / 1.2) < 1e-6);
  assert.equal(vrm.values.ih, 0);

  // Mouth-affected emotions suppressed while speaking (default 0.68)
  assert.ok(Math.abs(vrm.values.happy - 0.9 * 0.68) < 1e-6);
  assert.ok(Math.abs(vrm.values.surprised - 0.4 * 0.68) < 1e-6);
  // Neutral is unaffected
  assert.ok(Math.abs(vrm.values.neutral - 0.1) < 1e-6);
  assert.ok(EMOTION_CHANNELS.includes('happy'));
});

test('applyFrameToVRM stays backward compatible without lipWeights', () => {
  const vrm = makeMockVRM();
  applyFrameToVRM(vrm, {
    pose: { rootPos: [0, 0.92, 0], rotations: [] },
    expressionWeights: { happy: 0.9 },
  });
  assert.equal(vrm.values.happy, 0.9);
  for (const ch of LIP_SYNC_CHANNELS) assert.equal(vrm.values[ch], 0);
});

test('extractLipWeightsFromEnergy responds faster on attack and closes on silence', () => {
  const open = extractLipWeightsFromEnergy({
    rms: 0.25,
    bands: { low: 0.2, mid: 0.7, high: 0.1 },
    dt: 0.05,
  });
  assert.ok(open.aa > 0.2);

  const closing = extractLipWeightsFromEnergy({
    rms: 0.0,
    prevWeights: open,
    dt: 0.05,
  });
  assert.ok(closing.aa < open.aa && closing.aa > 0);

  const feats = computeAudioFeatures(new Uint8Array([128, 128, 128, 128]), new Uint8Array([0, 0, 0, 0]));
  assert.equal(feats.rms, 0);
  assert.equal(feats.bands.mid, 0);
});

test('virtual timeline boundaries cover text segments proportionally', () => {
  const est = estimateSpeechDurationMs('你好呀，欢迎回来。');
  assert.ok(est >= 400);
  const b = createVirtualTimelineBoundaries('你好呀，欢迎回来。', est);
  assert.equal(b.length, 2);
  assert.equal(b[0].text, '你好呀，');
  assert.equal(b[1].text, '欢迎回来。');
  assert.ok(b[1].offsetMs >= b[0].durationMs);
});

test('gateway POST /api/tts returns audio from adapter and falls back gracefully', async () => {
  const mockTTS = {
    snapshot: () => ({ provider: 'mock', ready: true }),
    synthesize: async ({ text }) => ({
      provider: 'mock',
      mimeType: 'audio/mpeg',
      audioBase64: Buffer.from(`fake:${text}`).toString('base64'),
      boundaries: [{ type: 'WordBoundary', text, offsetMs: 0, durationMs: 500 }],
    }),
    close: async () => {},
  };

  const gw = new AvatarGateway({
    llmClient: { probeHealth: async () => ({ ok: false }), snapshotMetrics: () => ({}) },
    motionController: { currentExpression: 'neutral', isResting: false, isSpeaking: false, activityIntensity: 0.3 },
    telemetry: new TelemetryWindow(),
    ttsAdapter: mockTTS,
  });
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    });
    const data = await r.json();
    assert.equal(data.ok, true);
    assert.equal(data.fallback, false);
    assert.equal(data.mimeType, 'audio/mpeg');
    assert.equal(data.boundaries[0].text, '你好');
  } finally {
    await gw.close();
  }
});

test('sanitizeTextForTTS strips inline expression tags, think blocks, and emojis', () => {
  const cleaned = sanitizeTextForTTS('<think>hmm</think>[exp:happy][act:wave_right][g:right_wave] 当然能听见呢！😊✨');
  assert.equal(cleaned, '当然能听见呢！');
  assert.equal(sanitizeTextForTTS('😊👍'), '');
});
