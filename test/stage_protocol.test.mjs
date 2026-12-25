import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPECTED_SKELETON_HASH } from '../src_vrm/assets/schema.mjs';
import { AvatarGateway } from '../src_vrm/gateway/server.mjs';
import { TelemetryWindow } from '../src_vrm/presentation/telemetry.mjs';
import { formatProprioception } from '../src_vrm/semantic/proprioception.mjs';
import { createAvatarEngine } from '../src_vrm/index.mjs';
import { normalizeBoundariesSnakeCase, sampleSparseMotionPatch } from '../src_vrm/gateway/stage_session.mjs';

function makeGateway(opts = {}) {
  const seenContexts = [];
  const llmClient = {
    baseUrl: 'http://127.0.0.1:8081',
    enableRuleFallback: true,
    probeHealth: async () => ({ ok: true }),
    warmup: async () => {},
    snapshotMetrics: () => ({}),
    planIntent: async (text, _hist, ctx) => {
      seenContexts.push({ slot: 0, text, ctx });
      return {
        source: 'mock',
        result: {
          operation: 'chat',
          base: { switchBase: false, intensity: 0.4, rest: false },
          intents: [],
        },
      };
    },
    generateDialogue: async (text, _hist, ctx) => {
      seenContexts.push({ slot: 1, text, ctx });
      return {
        source: 'mock',
        result: { reply: '看到啦。', expression: 'happy', gesture: 'none', engagement: 'short' },
      };
    },
  };
  const motionController = {
    currentExpression: 'neutral',
    isResting: false,
    isSpeaking: false,
    activityIntensity: 0.4,
    setExpression(e) { this.currentExpression = e; },
    releaseAction() {},
  };
  const gw = new AvatarGateway({
    llmClient,
    motionController,
    telemetry: new TelemetryWindow(),
    ...opts,
  });
  return { gw, seenContexts };
}

test('formatProprioception preserves state_version and hand_occupancy with long scene summary', () => {
  const text = formatProprioception(
    {
      state_version: 14,
      bodies: { vrm_main: { mode: 'chat', expression: 'neutral', active_action: 'none' } },
    },
    {
      scene: {
        scene_version: 15,
        summary_text: 'cup_main on desk_main held=true; lamp_desk power=on; ' + 'x'.repeat(800),
      },
      actorState: {
        expression: 'happy',
        is_speaking: false,
        hand_occupancy: { left: null, right: 'cup_main' },
      },
    },
  );
  assert.ok(text.includes('state_version=14'));
  assert.ok(text.includes('hands left=none right=cup_main'));
  assert.ok(text.includes('scene_version=15'));
  assert.ok(text.includes('cup_main on desk_main'));
  assert.ok(text.length < 980);
});

test('GET /api/actor and /api/actor/model.vrm report profile and serve configured VRM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'myfriend-vrm-'));
  const vrmPath = join(dir, 'test.vrm');
  writeFileSync(vrmPath, Buffer.from('glTF-mock-vrm'));

  const { gw } = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    // Without configured VRM
    let r = await fetch(`http://127.0.0.1:${port}/api/actor`);
    let profile = await r.json();
    assert.equal(profile.actor_id, 'vrm_main');
    assert.equal(profile.vrm_available, false);
    assert.equal(profile.vrm_url, null);
    assert.equal(profile.skeleton.bone_count, 53);
    assert.equal(profile.skeleton.sample_rate_hz, 20);
    assert.equal(profile.skeleton.skeleton_hash, EXPECTED_SKELETON_HASH);
    assert.equal(profile.skeleton.coordinate_system, 'right-handed-y-up-meters');
    assert.ok(profile.capabilities.lip_channels.includes('aa'));

    let modelResp = await fetch(`http://127.0.0.1:${port}/api/actor/model.vrm`);
    assert.equal(modelResp.status, 404);

    // With configured VRM
    gw.attachActorVrmPath(vrmPath);
    r = await fetch(`http://127.0.0.1:${port}/api/actor`);
    profile = await r.json();
    assert.equal(profile.vrm_available, true);
    assert.equal(profile.vrm_url, '/api/actor/model.vrm');

    modelResp = await fetch(`http://127.0.0.1:${port}/api/actor/model.vrm`);
    assert.equal(modelResp.status, 200);
    assert.equal(modelResp.headers.get('content-type'), 'model/gltf-binary');
    assert.equal(await modelResp.text(), 'glTF-mock-vrm');
  } finally {
    await gw.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/message forwards scene and actor_state into Slot 0 and Slot 1 proprioception', async () => {
  const { gw, seenContexts } = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '你右手拿着什么？',
        planner: 'llm',
        scene: {
          scene_version: 9,
          summary_text: 'cup_main on desk_main [held=true]; lamp_desk power=on',
        },
        actor_state: {
          expression: 'gentle',
          hand_occupancy: { left: null, right: 'cup_main' },
        },
      }),
    });
    const data = await r.json();
    assert.equal(data.ok, true);
    assert.equal(seenContexts.length, 2);
    for (const call of seenContexts) {
      assert.ok(call.ctx.includes('hands left=none right=cup_main'));
      assert.ok(call.ctx.includes('scene_version=9'));
      assert.ok(call.ctx.includes('lamp_desk power=on'));
    }
  } finally {
    await gw.close();
  }
});

test('MotionController seeds from external pose and exports sparse_frames only for masked bones', () => {
  const engine = createAvatarEngine({ useSyntheticAssets: true, loadDecisionWeights: false });
  const extRotations = Array.from({ length: 53 }, () => [0, 0, 0, 1]);
  extRotations[11] = [0.1, 0, 0, Math.sqrt(1 - 0.01)]; // rightUpperArm
  assert.equal(engine.motionController.seedFromExternalPose({
    root_pos: [0.1, 0.91, -0.2],
    rotations: extRotations,
  }), true);
  assert.deepEqual(engine.motionController.lastFeasiblePose.rootPos, [0.1, 0.91, -0.2]);

  const mask = ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'];
  const patch = sampleSparseMotionPatch(engine.motionController, 'right-挥手', mask, { frameCount: 4 });
  assert.equal(patch.mode, 'sparse_frames');
  assert.equal(patch.sample_rate_hz, 20);
  assert.equal(patch.frames.length, 4);
  for (const frame of patch.frames) {
    assert.deepEqual(Object.keys(frame.rotations).sort(), [...mask].sort());
    assert.equal(frame.root_pos, undefined);
  }
});

test('normalizeBoundariesSnakeCase maps camelCase Edge TTS boundaries', () => {
  const out = normalizeBoundariesSnakeCase([
    { type: 'WordBoundary', text: '你好', offsetMs: 100, durationMs: 312.5 },
  ]);
  assert.deepEqual(out, [
    { type: 'WordBoundary', text: '你好', offset_ms: 100, duration_ms: 312.5 },
  ]);
});

test('P1 stage loop: turn_start -> steps + cached mp3 -> step_ack dedup -> stale_state abort -> cancel', async () => {
  const mockTTS = {
    provider: 'edge',
    snapshot: () => ({ provider: 'edge', ready: true }),
    synthesize: async ({ text }) => ({
      provider: 'edge',
      mimeType: 'audio/mpeg',
      audioBase64: Buffer.from(`mp3:${text}`).toString('base64'),
      boundaries: [{ type: 'WordBoundary', text, offsetMs: 50, durationMs: 400 }],
    }),
    close: async () => {},
  };

  const { gw } = makeGateway({ ttsAdapter: mockTTS });
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    // Profile advertises P1 capabilities
    const actor = await (await fetch(`http://127.0.0.1:${port}/api/actor`)).json();
    assert.equal(actor.capabilities.supports_partial_patch, true);
    assert.equal(actor.capabilities.supports_step_loop, true);

    // turn_start returns speech + face patch with snake_case boundaries and audio_url
    const startResp = await (await fetch(`http://127.0.0.1:${port}/api/stage/turn_start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        turn_id: 'turn_p1_1',
        epoch: 10,
        prompt: '你好',
        planner: 'llm',
        scene: { scene_version: 14, summary_text: 'cup_main on desk_main' },
      }),
    })).json();
    assert.equal(startResp.ok, true);
    assert.equal(startResp.steps.length, 1);
    const step = startResp.steps[0];
    assert.equal(step.type, 'step');
    assert.equal(step.expected_scene_version, 14);
    assert.equal(step.continue, false);
    assert.ok(step.patch.face.expression_weights);
    assert.equal(step.patch.speech.tts.boundaries[0].offset_ms, 50);
    assert.ok(step.patch.speech.tts.audio_url.startsWith('/api/tts/'));
    assert.equal(startResp.end.type, 'turn_end');
    assert.equal(startResp.end.reason, 'completed');

    // Cached MP3 URL serves the synthesized bytes
    const audioResp = await fetch(`http://127.0.0.1:${port}${step.patch.speech.tts.audio_url}`);
    assert.equal(audioResp.status, 200);
    assert.equal(audioResp.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await audioResp.text(), 'mp3:看到啦。');

    // step_ack applied + idempotent duplicate check
    const ack1 = await (await fetch(`http://127.0.0.1:${port}/api/stage/step_ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: 'turn_p1_1', epoch: 10, seq: 1, status: 'applied' }),
    })).json();
    assert.equal(ack1.deduplicated, false);
    assert.equal(ack1.retry_allowed, false);

    const ack2 = await (await fetch(`http://127.0.0.1:${port}/api/stage/step_ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: 'turn_p1_1', epoch: 10, seq: 1, status: 'applied' }),
    })).json();
    assert.equal(ack2.deduplicated, true);

    // stale_state aborts without retrying
    const staleAck = await (await fetch(`http://127.0.0.1:${port}/api/stage/step_ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: 'turn_p1_1', epoch: 10, seq: 2, status: 'stale_state' }),
    })).json();
    assert.equal(staleAck.retry_allowed, false);
    assert.equal(staleAck.end.reason, 'stale_aborted');

    // cancel emits turn_end(cancelled)
    const cancelResp = await (await fetch(`http://127.0.0.1:${port}/api/stage/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: 'turn_p1_1', epoch: 11, reason: 'user_interrupt' }),
    })).json();
    assert.equal(cancelResp.end.type, 'turn_end');
    assert.equal(cancelResp.end.reason, 'cancelled');
    assert.equal(cancelResp.end.epoch, 11);

    // SSE stream emits step + turn_end
    const sseResp = await fetch(`http://127.0.0.1:${port}/api/stage/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: 'turn_sse_1', epoch: 12, prompt: '嗨', planner: 'llm' }),
    });
    assert.ok(sseResp.headers.get('content-type').includes('text/event-stream'));
    const sseText = await sseResp.text();
    assert.ok(sseText.includes('event: step'));
    assert.ok(sseText.includes('event: turn_end'));
  } finally {
    await gw.close();
  }
});

test('P2 Two-Bone Arm IK enforces desk surface floor and reachability', async () => {
  const { solveTwoBoneArmIK, buildFingerGripRotations, fingerBonesForSide } = await import('../src_vrm/motion/arm_ik.mjs');

  const okIk = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.164, 1.30, 0],
    targetWorldPos: [-0.22, 0.95, -0.25],
    minSurfaceY: 0.75,
  });
  assert.equal(okIk.reachable, true);
  assert.equal(okIk.upperArmQuat.length, 4);
  assert.equal(okIk.lowerArmQuat.length, 4);

  // Below desk surface gets clamped above top_y
  const clampedIk = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.164, 1.30, 0],
    targetWorldPos: [-0.22, 0.60, -0.25],
    minSurfaceY: 0.75,
  });
  assert.ok(clampedIk.clampedTarget[1] >= 0.77);

  // Far target returns reachable: false without throwing
  const farIk = solveTwoBoneArmIK({
    side: 'right',
    shoulderWorldPos: [-0.164, 1.30, 0],
    targetWorldPos: [5.0, 2.0, -5.0],
  });
  assert.equal(farIk.reachable, false);

  // Grip preset produces strictly 15 finger bones for that hand
  const fingers = buildFingerGripRotations('right', 'cylinder_medium');
  assert.deepEqual(Object.keys(fingers).sort(), [...fingerBonesForSide('right')].sort());
  assert.equal(Object.keys(fingers).length, 15);
});

test('P2 grasp and put-down emit arm+finger sparse_frames and attach_prop / detach_prop events', async () => {
  const { buildPropInteractionStep } = await import('../src_vrm/gateway/stage_session.mjs');
  const scene = {
    scene_version: 14,
    surfaces: [{ id: 'desk_main', top_y: 0.75 }],
    props: [
      {
        id: 'cup_main',
        label: '水杯',
        state: { held: false, holder: null },
        affordances: ['grasp', 'put_down'],
        sockets: {
          approach: [-0.22, 1.05, -0.35],
          grasp: { pos: [-0.22, 1.00, -0.28], grip_preset: 'cylinder_medium' },
        },
      },
    ],
  };

  const grasp = buildPropInteractionStep({
    turnId: 't_grasp',
    epoch: 5,
    seq: 1,
    prompt: '把桌上的水杯拿起来',
    scene,
    actorState: { anchor_pos: [0, 0, 0], hand_occupancy: { left: null, right: null } },
  });
  assert.equal(grasp.reachable, true);
  assert.equal(grasp.step.events[0].type, 'attach_prop');
  assert.equal(grasp.step.events[0].prop_id, 'cup_main');
  assert.equal(grasp.step.events[0].expected_scene_version, 14);
  assert.equal(grasp.step.patch.motion.bone_mask.length, 19); // 4 arm + 15 fingers
  assert.equal(grasp.step.patch.motion.frames.length, 3);

  const drop = buildPropInteractionStep({
    turnId: 't_drop',
    epoch: 6,
    seq: 1,
    prompt: '把水杯放下',
    scene: { ...scene, scene_version: 15 },
    actorState: { anchor_pos: [0, 0, 0], hand_occupancy: { left: null, right: 'cup_main' } },
  });
  assert.equal(drop.reachable, true);
  assert.equal(drop.step.events[0].type, 'detach_prop');
  assert.equal(drop.step.events[0].prop_id, 'cup_main');
  assert.equal(drop.step.events[0].expected_scene_version, 15);
});
