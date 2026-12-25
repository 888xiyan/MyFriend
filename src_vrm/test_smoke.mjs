/**
 * 零依赖端到端冒烟测试：验证 6 层核心模块、双槽位分流与 20Hz 求解验收。
 */

import assert from 'node:assert/strict';
import {
  BONE_NAMES_53,
  EXPRESSION_ENUM,
  FRAME_DT,
  createAvatarEngine,
  applyFrameToVRM,
  INTENT_VECTOR_DIM,
  encodeIntentVector,
  expressionToVA,
  createCommandEnvelope,
} from './index.mjs';
import { BODY_TRANSITION_SPEC } from './decision/body_transition.mjs';
import { BASE_POLICY_SPEC } from './decision/base_policy.mjs';
import { HEADING_MODEL_SPEC } from './decision/heading_model.mjs';
import { AR4_PRIOR_SPEC } from './decision/ar4_prior.mjs';
import { SKILL_SELECTOR_SPEC } from './decision/skill_selector.mjs';
import { countMLPParams } from './decision/math_net.mjs';

async function main() {
  // 1. 参数量规格核对
  assert.equal(
    countMLPParams(BODY_TRANSITION_SPEC.inDim, BODY_TRANSITION_SPEC.hiddenDim, BODY_TRANSITION_SPEC.outDim),
    28080,
    '底座原型转移模型参数量应为 28,080',
  );
  assert.equal(
    countMLPParams(BASE_POLICY_SPEC.inDim, BASE_POLICY_SPEC.hiddenDim, BASE_POLICY_SPEC.outDim),
    1103,
    '底座行为策略模型参数量应为 1,103',
  );
  assert.equal(BONE_NAMES_53.length, 53, '骨骼数应为 53');
  assert.equal(EXPRESSION_ENUM.length, 13, '情绪枚举数应为 13');
  assert.equal(HEADING_MODEL_SPEC.expectedParams, 205, '朝向岭回归参数量应为 205');
  assert.equal(AR4_PRIOR_SPEC.expectedParams, 905, 'AR(4) 参数量应为 905');
  assert.ok(SKILL_SELECTOR_SPEC.clipParams >= 3900 && SKILL_SELECTOR_SPEC.clipParams <= 15000);
  assert.ok(SKILL_SELECTOR_SPEC.cycleParams >= 3900 && SKILL_SELECTOR_SPEC.cycleParams <= 15000);

  // 1.1 方案一确定性意图编码器校验（24 维 + VA 坐标 + 存在标志位）
  const vecExplicitZero = encodeIntentVector({
    intent: {
      part: 'arm',
      side: 'left',
      actionKey: 'left-向上举过头部',
      height: 'high',
      amplitude: 1.0,
      speed: 1.0,
      hold: 0,
      delay: 0,
    },
    expression: 'happy',
  });
  assert.equal(vecExplicitZero.length, INTENT_VECTOR_DIM);
  assert.equal(vecExplicitZero[0], 1, 'part=arm one-hot');
  assert.equal(vecExplicitZero[4], 1, 'side=left one-hot');
  assert.equal(vecExplicitZero[7], 1, 'action=left-向上举过头部 one-hot');
  assert.equal(vecExplicitZero[13], 1, 'height=high one-hot');
  const [happyV, happyA] = expressionToVA('happy');
  assert.ok(Math.abs(vecExplicitZero[14] - happyV) < 1e-6);
  assert.ok(Math.abs(vecExplicitZero[15] - happyA) < 1e-6);
  assert.equal(vecExplicitZero[22], 1, '显式 hold=0 时存在标志位应为 1');
  assert.equal(vecExplicitZero[23], 1, '显式 delay=0 时存在标志位应为 1');

  const vecMissing = encodeIntentVector({ intent: { part: 'arm', side: 'right' }, expression: 'gentle' });
  assert.equal(vecMissing[20], 0, '缺失 amplitude 时存在标志位应为 0');
  assert.equal(vecMissing[22], 0, '缺失 hold 时存在标志位应为 0');

  const engine = createAvatarEngine({ enableRuleFallback: true });
  assert.equal(engine.assetMode, 'real', '挂载真实动作资产后 assetMode 应为 real');
  assert.equal(engine.weightsMode, 'real', '挂载训练权重后 weightsMode 应为 real');

  // 2. 指令模式：只经 Slot 0，绝不调 Slot 1
  const cmdResp = await engine.gateway.handleMessage('把左手举过头顶');
  assert.equal(cmdResp.ok, true);
  assert.equal(cmdResp.operation, 'command');
  assert.equal(cmdResp.slot1Called, false);
  assert.deepEqual(cmdResp.actions, ['left-向上举过头部']);

  // 3. 推进 120 帧 20Hz 控制管线（覆盖底座原型切换与局部动作融合）
  let lastFrame = null;
  for (let f = 0; f < 120; f++) {
    lastFrame = engine.motionController.step(FRAME_DT);
    assert.equal(lastFrame.pose.rotations.length, 53);
    engine.telemetry.record(lastFrame.telemetry, f * 50);
  }
  assert.ok(engine.telemetry.snapshot().count > 0);

  // 4. 闲聊模式：经 Slot 0 判定为 chat 后再调 Slot 1
  const chatResp = await engine.gateway.handleMessage('你好呀，今天好开心');
  assert.equal(chatResp.ok, true);
  assert.equal(chatResp.operation, 'chat');
  assert.equal(chatResp.slot1Called, true);
  assert.ok(EXPRESSION_ENUM.includes(chatResp.expression));

  // 5. 模拟写入 VRM 适配器
  const writtenBones = new Map();
  const writtenExpr = new Map();
  const fakeVrm = {
    humanoid: {
      getNormalizedBoneNode(name) {
        return {
          position: { set: () => {} },
          quaternion: { set: (...q) => writtenBones.set(name, q) },
        };
      },
    },
    expressionManager: {
      setValue: (k, v) => writtenExpr.set(k, v),
      update: () => {},
    },
  };
  applyFrameToVRM(fakeVrm, lastFrame);
  assert.equal(writtenBones.size, 53);
  assert.ok(writtenExpr.size > 0);

  // 6. 释放指令
  const relResp = await engine.gateway.handleMessage('放松休息一下');
  assert.equal(relResp.operation, 'release');
  assert.equal(relResp.slot1Called, false);

  // 7. 神经中枢（NeuralHub）阶段 A 协议与仲裁闭环校验
  const hub = engine.neuralHub;
  assert.ok(hub.listManifests().length >= 2, '应已注册 vrm_main 与 lamp_living');

  const t0 = 1_000_000;
  // 7.1 正常获得 right 锁（使用当前 epoch）
  const baseEpoch = hub.epoch;
  const r1 = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_test_01',
      epoch: baseEpoch,
      target_body: 'vrm_main',
      resources: ['body.arms.right'],
      priority: 'normal',
      ttl_ms: 2000,
      payload: { side: 'right', action: '挥手', actionKey: 'right-挥手' },
    }),
    t0,
  );
  assert.equal(r1.receipt.status, 'accepted');
  assert.equal(r1.receipt.retry_allowed, false);

  // 7.2 cmd_id 幂等去重
  const rDup = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_test_01',
      epoch: baseEpoch,
      target_body: 'vrm_main',
      resources: ['body.arms.right'],
      payload: { side: 'right', action: '挥手', actionKey: 'right-挥手' },
    }),
    t0 + 100,
  );
  assert.equal(rDup.deduplicated, true);
  assert.equal(rDup.receipt.receipt_id, r1.receipt.receipt_id);

  // 7.3 同优先级冲突返回 busy（含 remaining_ms 与 holder_cmd_id）
  const rBusy = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_test_02',
      epoch: baseEpoch,
      target_body: 'vrm_main',
      resources: ['body.arms.right'],
      priority: 'normal',
      ttl_ms: 2000,
      payload: { side: 'right', action: '挥手', actionKey: 'right-挥手' },
    }),
    t0 + 500,
  );
  assert.equal(rBusy.receipt.status, 'busy');
  assert.equal(rBusy.receipt.holder_cmd_id, 'cmd_test_01');
  assert.ok(rBusy.receipt.remaining_ms > 0);
  assert.equal(rBusy.receipt.retry_allowed, false);

  // 7.4 层级锁冲突：body.whole 与 body.arms.right 互斥；高优先级抢占返回 preempted
  const rPreempt = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_test_03',
      epoch: baseEpoch,
      target_body: 'vrm_main',
      resources: ['body.whole'],
      priority: 'user_interrupt',
      operation: 'release',
      payload: { action: 'release' },
    }),
    t0 + 600,
  );
  assert.equal(rPreempt.receipt.status, 'accepted');
  assert.equal(rPreempt.preemptedReceipts.length, 1);
  assert.equal(rPreempt.preemptedReceipts[0].status, 'preempted');
  assert.equal(rPreempt.preemptedReceipts[0].cmd_id, 'cmd_test_01');

  // 7.5 虚拟灯幂等回执：首次 accepted，二次 already_on；不支持动作 unsupported
  const lampEpoch = hub.epoch;
  const lampOn1 = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_lamp_01',
      epoch: lampEpoch,
      target_body: 'lamp_living',
      resources: ['device.power'],
      idempotent: true,
      payload: { action: 'turn_on' },
    }),
    t0 + 700,
  );
  assert.equal(lampOn1.receipt.status, 'accepted');

  const lampOn2 = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_lamp_02',
      epoch: lampEpoch,
      target_body: 'lamp_living',
      resources: ['device.power'],
      idempotent: true,
      payload: { action: 'turn_on' },
    }),
    t0 + 800,
  );
  assert.equal(lampOn2.receipt.status, 'already_on');

  const lampBad = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_lamp_03',
      epoch: lampEpoch,
      target_body: 'lamp_living',
      resources: ['device.power'],
      payload: { action: 'wave' },
    }),
    t0 + 900,
  );
  assert.equal(lampBad.receipt.status, 'unsupported');

  // 7.6 CAS 陈旧状态校验
  const rStale = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_stale_01',
      epoch: lampEpoch,
      target_body: 'lamp_living',
      resources: ['device.power'],
      expected_state_version: 1,
      payload: { action: 'turn_off' },
    }),
    t0 + 1000,
  );
  assert.equal(rStale.receipt.status, 'stale_state');

  // 7.7 租约超时自动回收（防死锁）
  const rLease = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_lease_01',
      epoch: lampEpoch,
      target_body: 'vrm_main',
      resources: ['body.arms.left'],
      ttl_ms: 500,
      payload: { side: 'left', action: '挥手', actionKey: 'left-挥手' },
    }),
    t0 + 1100,
  );
  assert.equal(rLease.receipt.status, 'accepted');
  const rAfterExpire = hub.dispatch(
    createCommandEnvelope({
      cmd_id: 'cmd_lease_02',
      epoch: lampEpoch,
      target_body: 'vrm_main',
      resources: ['body.arms.left'],
      ttl_ms: 500,
      payload: { side: 'left', action: '挥手', actionKey: 'left-挥手' },
    }),
    t0 + 5000,
  );
  assert.equal(rAfterExpire.receipt.status, 'accepted', '租约过期后应自动释放，不产生永久 busy');

  await engine.gateway.startServer({ host: '127.0.0.1', port: 0 });
  const { port } = engine.gateway.server.address();
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
  const state = await fetch(`http://127.0.0.1:${port}/api/state`).then((r) => r.json());
  assert.equal(health.assetMode, 'real');
  assert.equal(health.weightsMode, 'real');
  assert.equal(state.assetMode, 'real');
  assert.equal(state.weightsMode, 'real');

  await engine.gateway.close();
  console.log('SMOKE_TEST_OK', {
    frames: 120,
    telemetrySamples: engine.telemetry.snapshot().count,
    cmdActions: cmdResp.actions,
    chatExpression: chatResp.expression,
    fallbackCount: engine.telemetry.snapshot().fallbackCount,
    bodies: hub.listManifests().map((m) => m.body_id),
    snapshotVersion: hub.snapshot().state_version,
    weightsMode: engine.weightsMode,
    assetMode: engine.assetMode,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
