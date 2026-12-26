import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXPECTED_SKELETON_HASH } from '../src_vrm/assets/schema.mjs';
import { AvatarGateway } from '../src_vrm/gateway/server.mjs';
import { TelemetryWindow } from '../src_vrm/presentation/telemetry.mjs';

function makeGateway() {
  return new AvatarGateway({
    llmClient: { probeHealth: async () => ({ ok: false }), snapshotMetrics: () => ({}) },
    motionController: { currentExpression: 'neutral', isResting: false, isSpeaking: false, activityIntensity: 0.3 },
    telemetry: new TelemetryWindow(),
  });
}

test('gateway serves formal web frontend static files', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const html = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(html.status, 200);
    assert.ok(html.headers.get('content-type').includes('text/html'));
    assert.ok((await html.text()).includes('MyFriend Agency'));

    for (const asset of ['/styles.css', '/app.js', '/theater.js']) {
      const r = await fetch(`http://127.0.0.1:${port}${asset}`);
      assert.equal(r.status, 200, asset);
    }
  } finally {
    await gw.close();
  }
});

test('PATCH /api/pools/:pool/:id updates enabled and maxConcurrency dynamically', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/pools/slow/qwen-2b-sglang`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, maxConcurrency: 5, allowConcurrent: true }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.ok, true);
    assert.equal(data.instance.enabled, false);
    assert.equal(data.instance.maxConcurrency, 5);

    // Restore
    await fetch(`http://127.0.0.1:${port}/api/pools/slow/qwen-2b-sglang`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, maxConcurrency: 2 }),
    });
  } finally {
    await gw.close();
  }
});

test('POST /api/actors/upload registers actor, validates id, and serves model.vrm', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  const testActorId = 'test-upload-tmp';
  const testActorDir = resolve(gw.actorRegistry.actorsRoot, testActorId);

  try {
    // Reject invalid actor_id / path traversal
    const bad = await fetch(`http://127.0.0.1:${port}/api/actors/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_id: '../escape', version: '1.0.0' }),
    });
    assert.equal(bad.status, 400);

    // Valid upload with mock VRM and IK profile
    const ok = await fetch(`http://127.0.0.1:${port}/api/actors/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor_id: testActorId,
        version: '1.0.0',
        display_name: 'Temp Actor',
        skeleton_hash: EXPECTED_SKELETON_HASH,
        sample_rate_hz: 20,
        vrm_base64: Buffer.from('mock-vrm-bytes').toString('base64'),
        ik_profile: { arm_lengths: { upper: 0.25, lower: 0.22 }, max_jump_height_m: 0.3 },
      }),
    });
    assert.equal(ok.status, 201);
    const data = await ok.json();
    assert.equal(data.ok, true);
    assert.equal(data.actor.vrm_available, true);
    assert.equal(data.actor.vrm_url, `/api/actors/${testActorId}/1.0.0/model.vrm`);

    const modelResp = await fetch(`http://127.0.0.1:${port}${data.actor.vrm_url}`);
    assert.equal(modelResp.status, 200);
    assert.equal(await modelResp.text(), 'mock-vrm-bytes');
  } finally {
    await gw.close();
    rmSync(testActorDir, { recursive: true, force: true });
  }
});

test('POST /api/pools supports URL+APIKey for fast/slow and platform presets only for tts/encoder', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const presetsResp = await (await fetch(`http://127.0.0.1:${port}/api/pools/presets`)).json();
    assert.equal(presetsResp.ok, true);
    assert.equal(presetsResp.presets.tts.length, 1);
    assert.equal(presetsResp.presets.tts[0].preset_id, 'edge');
    assert.equal(presetsResp.presets.encoder.length, 1);
    assert.equal(presetsResp.presets.encoder[0].preset_id, 'det-2d');

    // Slow pool accepts URL + apiKey (key stored in memory only, never echoed)
    const addSlow = await fetch(`http://127.0.0.1:${port}/api/pools/slow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'my-sglang',
        type: 'openai-compat',
        url: 'http://127.0.0.1:30000/v1',
        apiKey: 'sk-secret-test-123',
        maxConcurrency: 3,
      }),
    });
    assert.equal(addSlow.status, 201);
    const slowData = await addSlow.json();
    assert.equal(slowData.instance.hasApiKey, true);
    assert.equal(slowData.instance.apiKey, undefined);

    // TTS pool rejects unknown preset / custom URL
    const badTTS = await fetch(`http://127.0.0.1:${port}/api/pools/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'custom-tts', url: 'http://evil.local/tts' }),
    });
    assert.equal(badTTS.status, 400);

    // TTS pool accepts platform-prepared preset (edge)
    const okTTS = await fetch(`http://127.0.0.1:${port}/api/pools/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'edge-extra', preset_id: 'edge' }),
    });
    assert.equal(okTTS.status, 201);
    const ttsData = await okTTS.json();
    assert.equal(ttsData.instance.voice, 'zh-CN-XiaoxiaoNeural');
  } finally {
    await gw.close();
  }
});

test('PATCH /api/actors/:id/:version/bindings persists resource selection on uploaded actor', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  const testActorId = 'test-bind-tmp';
  const testActorDir = resolve(gw.actorRegistry.actorsRoot, testActorId);
  try {
    const up = await fetch(`http://127.0.0.1:${port}/api/actors/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_id: testActorId, version: '1.0.0' }),
    });
    assert.equal(up.status, 201);

    const bind = await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/bindings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fast: 'qwen-0.8b', slow: 'qwen-4b-local', tts: 'edge-zh' }),
    });
    assert.equal(bind.status, 200);
    const bindData = await bind.json();
    assert.equal(bindData.bindings.fast, 'qwen-0.8b');
    assert.equal(bindData.bindings.tts, 'edge-zh');

    const actors = await (await fetch(`http://127.0.0.1:${port}/api/actors`)).json();
    const found = actors.actors.find((a) => a.key === `${testActorId}@1.0.0`);
    assert.equal(found.bindings.slow, 'qwen-4b-local');
  } finally {
    await gw.close();
    rmSync(testActorDir, { recursive: true, force: true });
  }
});

test('actor profile, avatar, version clone (+), and soul/memory (mind) endpoints work end-to-end', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  const testActorId = 'test-detail-tmp';
  const testActorDir = resolve(gw.actorRegistry.actorsRoot, testActorId);

  try {
    const up = await fetch(`http://127.0.0.1:${port}/api/actors/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_id: testActorId, version: '1.0.0', display_name: 'Detail Hero' }),
    });
    assert.equal(up.status, 201);

    // Update profile + avatar
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const profResp = await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gender: '女', personality: '温柔', bio: '测试简介', avatar_base64: tinyPng }),
    });
    assert.equal(profResp.status, 200);
    const profData = await profResp.json();
    assert.equal(profData.profile.gender, '女');
    assert.equal(profData.profile.personality, '温柔');
    assert.ok(profData.avatar_url);

    const avatarResp = await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/avatar`);
    assert.equal(avatarResp.status, 200);

    // Save and read soul & memory
    const putMind = await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/mind`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ soul: '温柔友善', memory: '喜欢喝热茶' }),
    });
    assert.equal(putMind.status, 200);
    const getMind = await (await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/mind`)).json();
    assert.equal(getMind.soul, '温柔友善');
    assert.equal(getMind.memory, '喜欢喝热茶');

    // Clone bumps version 1.0.0 -> 1.0.1 and copies soul/memory/profile
    const cloneResp = await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.0/clone`, {
      method: 'POST',
    });
    assert.equal(cloneResp.status, 201);
    const cloneData = await cloneResp.json();
    assert.equal(cloneData.actor.version, '1.0.1');
    assert.equal(cloneData.actor.key, `${testActorId}@1.0.1`);

    const clonedMind = await (await fetch(`http://127.0.0.1:${port}/api/actors/${testActorId}/1.0.1/mind`)).json();
    assert.equal(clonedMind.soul, '温柔友善');
    assert.equal(clonedMind.memory, '喜欢喝热茶');
  } finally {
    await gw.close();
    rmSync(testActorDir, { recursive: true, force: true });
  }
});

test('default actor self-contained export manifest and ZIP download work cleanly', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const manifest = await (await fetch(`http://127.0.0.1:${port}/api/actors/default/1.0.0/export-manifest`)).json();
    assert.equal(manifest.ok, true);
    const byId = Object.fromEntries(manifest.groups.map((g) => [g.id, g]));
    for (const id of ['identity', 'soul', 'memory', 'motion', 'decision', 'ik', 'parser']) {
      assert.equal(byId[id].available, true, `expected ${id} to be available`);
    }
    assert.equal(byId.chat_history.defaultChecked, false);

    const emptyResp = await fetch(`http://127.0.0.1:${port}/api/actors/default/1.0.0/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ include: [] }),
    });
    assert.equal(emptyResp.status, 400);

    const zipResp = await fetch(`http://127.0.0.1:${port}/api/actors/default/1.0.0/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ include: ['identity', 'soul', 'memory', 'parser'] }),
    });
    assert.equal(zipResp.status, 200);
    assert.equal(zipResp.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await zipResp.arrayBuffer());
    // Standard ZIP local file header magic: PK\x03\x04
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
    assert.equal(buf[2], 0x03);
    assert.equal(buf[3], 0x04);
    assert.ok(buf.toString('utf8').includes('default-1.0.0/soul.md'));
    assert.ok(buf.toString('utf8').includes('default-1.0.0/parser/aliases.json'));
  } finally {
    await gw.close();
  }
});

test('DELETE /api/pools/:pool/:id blocks when occupied and deletes when active is 0', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    // Acquire encoder/det-24d -> cannot delete while occupied
    const jobResp = await (await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_key: 'default@1.0.0', owner_type: 'internal_preview', pool: 'encoder' }),
    })).json();
    assert.equal(jobResp.ok, true);

    const busyDel = await fetch(`http://127.0.0.1:${port}/api/pools/encoder/det-24d`, { method: 'DELETE' });
    assert.equal(busyDel.status, 409);

    // Release job -> occupancy drops to 0 -> delete succeeds
    await fetch(`http://127.0.0.1:${port}/api/jobs/${jobResp.job.job_id}`, { method: 'DELETE' });
    const okDel = await fetch(`http://127.0.0.1:${port}/api/pools/encoder/det-24d`, { method: 'DELETE' });
    assert.equal(okDel.status, 200);
    const delData = await okDel.json();
    assert.equal(delData.ok, true);
    assert.equal(delData.deleted.id, 'det-24d');
  } finally {
    await gw.close();
  }
});

test('parseSGLangReply parses whitelisted [act:xx] and maps legacy gestures', async () => {
  const { parseSGLangReply } = await import('../src_vrm/semantic/sglang_client.mjs');
  const r1 = parseSGLangReply('[exp:excited][act:balloon_catch] 我来接住！');
  assert.equal(r1.expression, 'excited');
  assert.equal(r1.action, 'balloon_catch');
  assert.equal(r1.reply, '我来接住！');

  const r2 = parseSGLangReply('[exp:happy][act:illegal_hack] 你好');
  assert.equal(r2.action, null);
  assert.equal(r2.reply, '你好');

  const r3 = parseSGLangReply('[exp:gentle][g:left_wave] 嗨！');
  assert.equal(r3.action, 'wave_left');
});
