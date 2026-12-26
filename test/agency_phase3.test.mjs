import test from 'node:test';
import assert from 'node:assert/strict';
import { AvatarGateway } from '../src_vrm/gateway/server.mjs';
import { TelemetryWindow } from '../src_vrm/presentation/telemetry.mjs';

function makeGateway() {
  return new AvatarGateway({
    llmClient: { probeHealth: async () => ({ ok: false }), snapshotMetrics: () => ({}) },
    motionController: { currentExpression: 'neutral', isResting: false, isSpeaking: false, activityIntensity: 0.3 },
    telemetry: new TelemetryWindow(),
  });
}

test('internal_preview job claims 1 pool slot + actor workstation and releases on DELETE', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const createResp = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_key: 'default@1.0.0', owner_type: 'internal_preview', pool: 'encoder' }),
    });
    assert.equal(createResp.status, 201);
    const created = await createResp.json();
    assert.equal(created.ok, true);
    assert.equal(created.job.owner_type, 'internal_preview');
    assert.equal(created.job.worker_pid, null);

    // Pool slot active incremented by 1
    const pools = await (await fetch(`http://127.0.0.1:${port}/api/pools`)).json();
    assert.equal(pools.pools.encoder[0].active, 1);

    // Second claim on same working actor returns 409 busy
    const busyResp = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_key: 'default@1.0.0', owner_type: 'internal_preview' }),
    });
    assert.equal(busyResp.status, 409);

    // Heartbeat succeeds
    const hb = await (await fetch(`http://127.0.0.1:${port}/api/jobs/${created.job.job_id}/heartbeat`, { method: 'POST' })).json();
    assert.equal(hb.ok, true);

    // Release frees both pool slot and actor workstation
    const del = await (await fetch(`http://127.0.0.1:${port}/api/jobs/${created.job.job_id}`, { method: 'DELETE' })).json();
    assert.equal(del.ok, true);
    assert.equal(del.job.state, 'ended');

    const poolsAfter = await (await fetch(`http://127.0.0.1:${port}/api/pools`)).json();
    assert.equal(poolsAfter.pools.encoder[0].active, 0);
  } finally {
    await gw.close();
  }
});

test('external_worker spawns isolated process, enforces session token, and destroys cleanly', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const createResp = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor_key: 'default@1.0.0',
        owner_type: 'external_worker',
        pool: 'encoder',
        auto_destroy_ms: 10000,
      }),
    });
    assert.equal(createResp.status, 201);
    const { job } = await createResp.json();
    assert.ok(job.worker_pid > 0);
    assert.ok(job.worker_endpoint.startsWith('http://127.0.0.1:'));
    assert.ok(job.session_token);

    // External worker rejects wrong token
    const badStep = await fetch(`${job.worker_endpoint}/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-session-token': 'wrong' },
      body: JSON.stringify({ seq: 1 }),
    });
    assert.equal(badStep.status, 401);

    // External worker accepts valid token directly
    const okStep = await (await fetch(`${job.worker_endpoint}/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-session-token': job.session_token },
      body: JSON.stringify({ seq: 1 }),
    })).json();
    assert.equal(okStep.ok, true);
    assert.equal(okStep.received_seq, 1);

    // Active destroy reclaims slot and actor
    const del = await (await fetch(`http://127.0.0.1:${port}/api/jobs/${job.job_id}`, { method: 'DELETE' })).json();
    assert.equal(del.ok, true);
    assert.equal(del.job.state, 'ended');

    const poolsAfter = await (await fetch(`http://127.0.0.1:${port}/api/pools`)).json();
    assert.equal(poolsAfter.pools.encoder[0].active, 0);
  } finally {
    await gw.close();
  }
});

test('external_worker self-destructs on internal auto_destroy_ms timeout and releases slot', async () => {
  const gw = makeGateway();
  const srv = await gw.startServer({ host: '127.0.0.1', port: 0 });
  const port = srv.address().port;
  try {
    const createResp = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor_key: 'default@1.0.0',
        owner_type: 'external_worker',
        pool: 'encoder',
        auto_destroy_ms: 300,
      }),
    });
    assert.equal(createResp.status, 201);
    const { job } = await createResp.json();

    // Wait for worker internal timeout self-destroy
    await new Promise((r) => setTimeout(r, 750));

    const jobsList = await (await fetch(`http://127.0.0.1:${port}/api/jobs`)).json();
    const ended = jobsList.jobs.find((j) => j.job_id === job.job_id);
    assert.equal(ended.state, 'ended');
    assert.equal(ended.exit_reason, 'auto_destroy_timeout');

    const poolsAfter = await (await fetch(`http://127.0.0.1:${port}/api/pools`)).json();
    assert.equal(poolsAfter.pools.encoder[0].active, 0);
  } finally {
    await gw.close();
  }
});
