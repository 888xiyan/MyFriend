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
} from './index.mjs';
import { BODY_TRANSITION_SPEC } from './decision/body_transition.mjs';
import { BASE_POLICY_SPEC } from './decision/base_policy.mjs';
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

  const engine = createAvatarEngine({ useSyntheticAssets: true, enableRuleFallback: true });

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

  await engine.gateway.close();
  console.log('SMOKE_TEST_OK', {
    frames: 120,
    telemetrySamples: engine.telemetry.snapshot().count,
    cmdActions: cmdResp.actions,
    chatExpression: chatResp.expression,
    fallbackCount: engine.telemetry.snapshot().fallbackCount,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
