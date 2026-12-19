/**
 * MyFriend 统一入口：装配 6 层解耦动作与对话引擎。
 */

import { TrajectoryStore } from './assets/trajectory_store.mjs';
import { AR4AngularPrior } from './decision/ar4_prior.mjs';
import { BasePolicyModel } from './decision/base_policy.mjs';
import { BodyTransitionModel } from './decision/body_transition.mjs';
import { HeadingRidgeModel } from './decision/heading_model.mjs';
import { SkillSelectorModel } from './decision/skill_selector.mjs';
import { AvatarGateway } from './gateway/server.mjs';
import { MotionController } from './motion/controller.mjs';
import { TelemetryWindow } from './presentation/telemetry.mjs';
import { VirtualLampBody, VRMBodyAdapter } from './protocol/body_adapter.mjs';
import { NeuralHub } from './protocol/hub.mjs';
import { DualSlotLLMClient } from './semantic/llm_client.mjs';

export function createAvatarEngine(options = {}) {
  // 第 5 层：资产与协议层
  const trajectoryStore = new TrajectoryStore();
  if (options.useSyntheticAssets !== false) {
    trajectoryStore.initSyntheticDefaults();
  }

  // 第 4 层：动作决策层
  const bodyTransition = new BodyTransitionModel({ seed: options.seed ?? 13 });
  const headingModel = new HeadingRidgeModel();
  const basePolicy = new BasePolicyModel({ seed: 29 });
  const skillSelector = new SkillSelectorModel({ seed: 71 });
  const ar4Prior = new AR4AngularPrior();

  // 第 6 层：姿态混合与求解层（20Hz 主控管线）
  const motionController = new MotionController({
    trajectoryStore,
    bodyTransition,
    headingModel,
    basePolicy,
    skillSelector,
    ar4Prior,
  });

  // 第 3 层：语义与对话层（0.8B LLM 双 KV Cache 槽位）
  const llmClient = new DualSlotLLMClient({
    baseUrl: options.llamaServerUrl ?? 'http://127.0.0.1:8080',
    timeoutMs: options.llmTimeoutMs ?? 20000,
    enableRuleFallback: options.enableRuleFallback !== false,
  });

  // 第 1 层：遥测看板缓冲（10Hz / 15s 滑窗）
  const telemetry = new TelemetryWindow({ sampleHz: 10, windowSeconds: 15 });

  // 神经中枢（协议信封 / 层级资源锁 / 低频语义快照 / 多身体注册）
  const neuralHub = new NeuralHub();
  const vrmBody = new VRMBodyAdapter(motionController, { bodyId: 'vrm_main' });
  const virtualLamp = new VirtualLampBody({ bodyId: 'lamp_living', initialPower: 'off' });
  neuralHub.registerBody(vrmBody);
  neuralHub.registerBody(virtualLamp);

  // 第 2 层：网关与编排层
  const gateway = new AvatarGateway({
    llmClient,
    motionController,
    telemetry,
    neuralHub,
    idleReleaseMs: options.idleReleaseMs,
  });

  return {
    trajectoryStore,
    bodyTransition,
    headingModel,
    basePolicy,
    skillSelector,
    ar4Prior,
    motionController,
    llmClient,
    telemetry,
    neuralHub,
    vrmBody,
    virtualLamp,
    gateway,
  };
}

export * from './assets/schema.mjs';
export { applyFrameToVRM } from './presentation/vrm_adapter.mjs';
export {
  INTENT_VECTOR_DIM,
  EXPRESSION_VA_MAP,
  encodeIntentVector,
  expressionToVA,
} from './decision/intent_encoder.mjs';
export {
  SCHEMA_VERSION,
  PRIORITY_LEVELS,
  RECEIPT_STATUS,
  createCommandEnvelope,
  createReceiptEnvelope,
} from './protocol/envelopes.mjs';
export { NeuralHub } from './protocol/hub.mjs';
export { ResourceLockManager } from './protocol/lock_manager.mjs';
export { StateStore } from './protocol/state_store.mjs';
export { VRMBodyAdapter, VirtualLampBody } from './protocol/body_adapter.mjs';
