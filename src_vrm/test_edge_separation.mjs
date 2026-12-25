/**
 * 边缘设备主控与大模型彻底分离测试：
 * 覆盖流程图 A/B/C/D/E/F/G/H/I/J/K/L 全部分支、AbortSignal 防覆盖、看门狗超时与 HTTP 解耦。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BrainService } from './brain/service.mjs';
import { EdgeRuntime } from './edge/runtime.mjs';
import { EdgeServer } from './edge/server.mjs';
import { VirtualLampBody } from './protocol/body_adapter.mjs';
import { DualSlotLLMClient } from './semantic/llm_client.mjs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 1. 静态依赖隔离校验：src_vrm/edge 不得依赖 semantic / brain / gateway
  for (const file of ['src_vrm/edge/runtime.mjs', 'src_vrm/edge/server.mjs']) {
    const code = readFileSync(resolve(file), 'utf8');
    assert.ok(!/from\s+['"].*(semantic|brain|gateway)/.test(code), `${file} 必须保持零 LLM/Brain/Gateway 依赖`);
  }

  // 2. 构造纯边缘运行时（零 LLM）+ 模拟失败的云端连接 C
  const receivedReceipts = [];
  const runtime = new EdgeRuntime({
    cloudConnector: async () => {
      throw new Error('cloud offline');
    },
    onReceipt: (rcpt) => receivedReceipts.push(rcpt),
  });
  runtime.registerBody(new VirtualLampBody({ bodyId: 'lamp_living', initialPower: 'off' }));
  runtime.registerBody({
    manifest: {
      body_id: 'mock_arm',
      body_type: 'mock',
      transport: 'local_memory',
      resources: {
        'arm.right': { exclusive: true },
      },
      actions: [{ name: 'move', resources: ['arm.right'], idempotent: false, interruptible: true }],
    },
    supportsAction: (a) => a === 'move',
    getSemanticState: () => ({ online: true, execution_status: 'idle' }),
    execute: () => ({ status: 'accepted', reason: 'started' }),
  });

  // B -> C 异步云端连接失败不阻塞本地输入 D
  const cloudRes = await runtime.connectCloudAsync();
  assert.equal(cloudRes.ok, false);
  assert.equal(runtime.cloudState, 'error');

  // D -> F -> G -> H: 本地输入在云端离线时照常工作
  const lampOn = runtime.submitLocal({
    cmd_id: 'local_lamp_1',
    target_body: 'lamp_living',
    resources: ['device.power'],
    idempotent: true,
    payload: { action: 'turn_on' },
  });
  assert.equal(lampOn.receipt.status, 'accepted');
  const lampDup = runtime.submitLocal({
    cmd_id: 'local_lamp_2',
    target_body: 'lamp_living',
    resources: ['device.power'],
    idempotent: true,
    payload: { action: 'turn_on' },
  });
  assert.equal(lampDup.receipt.status, 'already_on');

  // I -> J -> L: 异步执行完成并释放锁
  const okRun = runtime.submitLocal(
    { cmd_id: 'arm_ok_1', target_body: 'mock_arm', resources: ['arm.right'], ttl_ms: 500, payload: { action: 'move' } },
    {
      asyncExecute: async ({ signal }) => {
        await delay(30);
        assert.equal(signal.aborted, false);
        return { reason: 'move finished', statePatch: { last_result: 'ok' } };
      },
    },
  );
  assert.equal(okRun.receipt.status, 'accepted');
  const okFinal = await okRun.taskPromise;
  assert.equal(okFinal.status, 'completed');
  assert.equal(runtime.getOwnState().bodies.mock_arm.execution_status, 'idle');
  assert.equal(runtime.getOwnState().bodies.mock_arm.active_locks.length, 0);

  // I -> J -> K (异常): 异步执行抛错 -> 释放锁 + 状态更新 error
  const errRun = runtime.submitLocal(
    { cmd_id: 'arm_err_1', target_body: 'mock_arm', resources: ['arm.right'], ttl_ms: 500, payload: { action: 'move' } },
    {
      asyncExecute: async () => {
        await delay(10);
        throw new Error('motor stall');
      },
    },
  );
  const errFinal = await errRun.taskPromise;
  assert.equal(errFinal.status, 'safety_blocked');
  assert.equal(runtime.getOwnState().bodies.mock_arm.execution_status, 'error');
  assert.equal(runtime.getOwnState().bodies.mock_arm.active_locks.length, 0);

  // I -> J -> K (Watchdog 超时): 自动 abort + 释放锁
  let sawAbort = false;
  const timeoutRun = runtime.submitLocal(
    { cmd_id: 'arm_to_1', target_body: 'mock_arm', resources: ['arm.right'], ttl_ms: 50, payload: { action: 'move' } },
    {
      asyncExecute: async ({ signal }) => {
        await delay(200);
        sawAbort = signal.aborted;
      },
      timeoutMs: 40,
    },
  );
  const timeoutFinal = await timeoutRun.taskPromise;
  assert.equal(timeoutFinal.status, 'timeout');
  assert.equal(runtime.getOwnState().bodies.mock_arm.active_locks.length, 0);
  await delay(180);
  assert.equal(sawAbort, true, 'Watchdog 超时应触发 AbortSignal');

  // 抢占防覆盖：高优先级输入打断旧 J，旧 J 晚结束时绝不能覆盖新状态
  let preemptedAborted = false;
  const slowRun = runtime.submitLocal(
    { cmd_id: 'arm_slow', target_body: 'mock_arm', resources: ['arm.right'], priority: 'normal', ttl_ms: 1000, payload: { action: 'move' } },
    {
      asyncExecute: async ({ signal }) => {
        await delay(80);
        preemptedAborted = signal.aborted;
        return { statePatch: { last_result: 'stale_overwrite' } };
      },
    },
  );
  const urgentRun = runtime.submitLocal(
    { cmd_id: 'arm_urgent', target_body: 'mock_arm', resources: ['arm.right'], priority: 'user_interrupt', ttl_ms: 1000, payload: { action: 'move' } },
    {
      asyncExecute: async () => {
        await delay(20);
        return { statePatch: { last_result: 'urgent_ok' } };
      },
    },
  );
  assert.equal(urgentRun.preemptedReceipts.length, 1);
  assert.equal(urgentRun.preemptedReceipts[0].status, 'preempted');
  const [slowRes, urgentRes] = await Promise.all([slowRun.taskPromise, urgentRun.taskPromise]);
  assert.equal(slowRes.ignored, true);
  assert.equal(urgentRes.status, 'completed');
  assert.equal(preemptedAborted, true);
  assert.equal(runtime.getOwnState().bodies.mock_arm.last_result, 'urgent_ok');

  // 3. 独立 EdgeServer (HTTP) + BrainService 解耦联调
  const edgeServer = new EdgeServer({ runtime });
  await edgeServer.start({ host: '127.0.0.1', port: 0 });
  const port = edgeServer.server.address().port;
  try {
    const edgeUrl = `http://127.0.0.1:${port}`;
    const health = await (await fetch(`${edgeUrl}/api/health`)).json();
    assert.equal(health.role, 'edge');
    assert.equal(health.llmDependent, false);

    const brain = new BrainService({
      llmClient: new DualSlotLLMClient({ enableRuleFallback: true }),
      edgeUrl,
      defaultTargetBody: 'mock_arm',
    });
    const chatRes = await brain.processMessage('你好呀，今天好开心');
    assert.equal(chatRes.operation, 'chat');
    assert.equal(chatRes.slot1Called, true);

    const cmdRes = await brain.processMessage('举起右手');
    assert.equal(cmdRes.operation, 'command');
    assert.equal(cmdRes.slot1Called, false);
    assert.ok(cmdRes.receipts.length >= 1);
  } finally {
    await edgeServer.close();
  }

  console.log('EDGE_SEPARATION_OK', {
    receiptsEmitted: receivedReceipts.length,
    finalArmResult: runtime.getOwnState().bodies.mock_arm.last_result,
    lampPower: runtime.getOwnState().bodies.lamp_living.power,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
