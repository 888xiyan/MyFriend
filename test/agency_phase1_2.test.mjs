import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPECTED_SKELETON_HASH } from '../src_vrm/assets/schema.mjs';
import { loadAgencyConfig, loadRoutesConfig } from '../src_vrm/agency/config.mjs';
import { ResourcePoolManager } from '../src_vrm/agency/pools.mjs';
import { preflightActor } from '../src_vrm/agency/preflight.mjs';
import { ActorRegistry } from '../src_vrm/agency/actor_registry.mjs';
import { OrderedRouter } from '../src_vrm/agency/router.mjs';
import { AvatarGateway } from '../src_vrm/gateway/server.mjs';
import { TelemetryWindow } from '../src_vrm/presentation/telemetry.mjs';

test('loadAgencyConfig loads example config and rejects plaintext secrets', () => {
  const loaded = loadAgencyConfig();
  assert.ok(loaded.config.pools.fast.length >= 1);
  assert.equal(loaded.config.security.allow_custom_code, false);

  const dir = mkdtempSync(join(tmpdir(), 'myfriend-cfg-'));
  const badPath = join(dir, 'myfriend.config.json');
  writeFileSync(badPath, JSON.stringify({
    pools: { slow: [{ id: 'bad', type: 'openai-compat', apiKey: 'sk-leak' }] },
  }));
  try {
    assert.throws(() => loadAgencyConfig(badPath, { rootDir: dir }), /Forbidden plaintext secret/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResourcePoolManager enforces maxConcurrency, pool_full, and FIFO queuing', async () => {
  const pm = new ResourcePoolManager({
    fast: [{ id: 'needle-r6', type: 'needle', enabled: true, allowConcurrent: false, maxConcurrency: 4, timeoutMs: 500 }],
  });
  const a1 = await pm.acquire('fast', 'needle-r6');
  assert.equal(a1.ok, true);

  // allowConcurrent=false clamps maxConcurrency to 1
  const a2 = await pm.acquire('fast', 'needle-r6', { wait: false });
  assert.equal(a2.ok, false);
  assert.equal(a2.reason, 'pool_full');

  // Queued acquire wakes up when a1 releases
  const waiting = pm.acquire('fast', 'needle-r6', { wait: true, timeoutMs: 500 });
  setTimeout(() => a1.lease.release({ latencyMs: 12 }), 15);
  const a3 = await waiting;
  assert.equal(a3.ok, true);
  a3.lease.release();
  assert.equal(pm.snapshot().fast[0].active, 0);
});

test('preflightActor and ActorRegistry enforce skeleton hash, path traversal, custom code gate, and multi-version pinning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'myfriend-actors-'));
  try {
    // Valid v1.0.0
    const v1 = join(dir, 'alice', '1.0.0');
    mkdirSync(v1, { recursive: true });
    writeFileSync(join(v1, 'avatar.vrm'), 'mock');
    writeFileSync(join(v1, 'actor.json'), JSON.stringify({
      actor_id: 'alice',
      version: '1.0.0',
      skeleton_hash: EXPECTED_SKELETON_HASH,
      sample_rate_hz: 20,
      assets: { vrm: 'avatar.vrm' },
    }));

    // Degraded v2.0.0 (missing optional vrm)
    const v2 = join(dir, 'alice', '2.0.0');
    mkdirSync(v2, { recursive: true });
    writeFileSync(join(v2, 'actor.json'), JSON.stringify({
      actor_id: 'alice',
      version: '2.0.0',
      skeleton_hash: EXPECTED_SKELETON_HASH,
      sample_rate_hz: 20,
      assets: { vrm: 'missing.vrm' },
    }));

    // Invalid (path traversal + custom_code)
    const bad = join(dir, 'bob', '0.1.0');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'actor.json'), JSON.stringify({
      actor_id: 'bob',
      version: '0.1.0',
      skeleton_hash: 'wrong_hash',
      sample_rate_hz: 20,
      intent_parser: { mode: 'custom_code' },
      assets: { vrm: '../../etc/passwd' },
    }));

    const pfBad = preflightActor(bad);
    assert.equal(pfBad.health, 'invalid');
    assert.ok(pfBad.checks.some((c) => c.name === 'custom_code_policy' && !c.ok));
    assert.ok(pfBad.checks.some((c) => c.name === 'asset_path_vrm' && !c.ok));

    const reg = new ActorRegistry({ actorsRoot: dir, allowCustomCode: false });
    reg.scan();
    assert.equal(reg.get('alice@1.0.0').health, 'valid');
    assert.equal(reg.get('alice@2.0.0').health, 'degraded');
    assert.equal(reg.get('bob@0.1.0').health, 'invalid');

    // Cannot claim invalid actor
    assert.equal(reg.claim('bob@0.1.0').reason, 'actor_invalid');

    // Working version is protected from hot overwrite on rescan
    assert.equal(reg.claim('alice@1.0.0', { owner_type: 'internal_preview', job_id: 'j1' }).ok, true);
    reg.scan();
    assert.equal(reg.get('alice@1.0.0').work_state, 'working');
    assert.equal(reg.get('alice@1.0.0').occupancy.job_id, 'j1');
    reg.release('alice@1.0.0', { jobId: 'j1' });
    assert.equal(reg.get('alice@1.0.0').work_state, 'idle');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OrderedRouter.explain reports matched rule, pool_full fallback, disabled, and tag_mismatch', async () => {
  const pm = new ResourcePoolManager(loadAgencyConfig().config.pools);
  const router = new OrderedRouter({ routesConfig: loadRoutesConfig().routes, poolManager: pm });

  const r1 = router.explain({ operation: 'command', complexity: 'low' });
  assert.equal(r1.matched_rule_id, 'reflex-short-cmd');
  assert.equal(r1.selected.fast, 'needle-r6');

  // Occupy needle-r6 so router falls back to qwen-0.8b
  const lease = await pm.acquire('fast', 'needle-r6');
  const r2 = router.explain({ operation: 'command', complexity: 'low' });
  assert.equal(r2.selected.fast, 'qwen-0.8b');
  assert.equal(r2.pools.fast.trace[0].reason, 'pool_full');
  lease.lease.release();

  // cloud-gpt is disabled in example config
  const r3 = router.explain({ operation: 'chat' });
  assert.equal(r3.matched_rule_id, 'complex-chat-default');
  assert.equal(r3.selected.slow, 'qwen-2b-sglang');
  assert.ok(r3.pools.slow.trace.some((t) => t.id === 'cloud-gpt' && t.reason === 'disabled'));
});

test('Gateway exposes /api/actors, /api/pools, and POST /api/route/explain', async () => {
  const gw = new AvatarGateway({
    llmClient: { probeHealth: async () => ({ ok: false }), snapshotMetrics: () => ({}) },
    motionController: { currentExpression: 'neutral', isResting: false, isSpeaking: false, activityIntensity: 0.3 },
    telemetry: new TelemetryWindow(),
  });
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const actors = await (await fetch(`http://127.0.0.1:${port}/api/actors`)).json();
    assert.equal(actors.ok, true);
    assert.ok(actors.actors.some((a) => a.key === 'default@1.0.0'));

    const pools = await (await fetch(`http://127.0.0.1:${port}/api/pools`)).json();
    assert.equal(pools.ok, true);
    assert.ok(Array.isArray(pools.pools.fast));

    const explain = await (await fetch(`http://127.0.0.1:${port}/api/route/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'command', complexity: 'low' }),
    })).json();
    assert.equal(explain.ok, true);
    assert.equal(explain.matched_rule_id, 'reflex-short-cmd');
    assert.equal(explain.selected.fast, 'needle-r6');
  } finally {
    await gw.close();
  }
});
