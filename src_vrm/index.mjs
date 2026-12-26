/**
 * MyFriend 统一入口：装配 6 层解耦动作与对话引擎。
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrajectoryStore } from './assets/trajectory_store.mjs';
import { AR4AngularPrior } from './decision/ar4_prior.mjs';
import { BasePolicyModel } from './decision/base_policy.mjs';
import { BodyTransitionModel } from './decision/body_transition.mjs';
import { HeadingRidgeModel } from './decision/heading_model.mjs';
import { SkillSelectorModel } from './decision/skill_selector.mjs';
import { defaultDecisionWeightDir, loadDecisionWeights } from './decision/weight_io.mjs';
import { BrainService } from './brain/service.mjs';
import { EdgeRuntime } from './edge/runtime.mjs';
import { EdgeServer } from './edge/server.mjs';
import { AvatarGateway } from './gateway/server.mjs';
import { MotionController } from './motion/controller.mjs';
import { TelemetryWindow } from './presentation/telemetry.mjs';
import { VirtualLampBody, VRMBodyAdapter } from './protocol/body_adapter.mjs';
import { NeuralHub } from './protocol/hub.mjs';
import { DualSlotLLMClient } from './semantic/llm_client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function defaultMotionAssetDir(rootDir = ROOT) {
  return resolve(rootDir, 'assets/motion');
}

function loadMotionAssets(trajectoryStore, options) {
  const assetDir = options.motionAssetDir ?? defaultMotionAssetDir(ROOT);
  if (options.useSyntheticAssets === true) {
    console.warn('[MyFriend] assetMode=fallback: using synthetic trajectories');
    trajectoryStore.initSyntheticDefaults();
    return { assetMode: 'fallback', assetDir, assetSource: 'synthetic' };
  }

  try {
    const loaded = trajectoryStore.loadFromDirectorySync(assetDir);
    if (loaded) {
      return {
        assetMode: 'real',
        assetDir,
        assetSource: trajectoryStore.assetSource,
      };
    }
    console.warn(`[MyFriend] assetMode=fallback: motion assets missing at ${assetDir}; using synthetic trajectories`);
  } catch (err) {
    console.warn(`[MyFriend] assetMode=fallback: failed to load motion assets (${err?.message ?? err}); using synthetic trajectories`);
    trajectoryStore.reset();
  }
  trajectoryStore.initSyntheticDefaults();
  return { assetMode: 'fallback', assetDir, assetSource: 'synthetic' };
}

export function createAvatarEngine(options = {}) {
  // 第 5 层：资产与协议层
  const trajectoryStore = new TrajectoryStore();
  const assets = loadMotionAssets(trajectoryStore, options);
  const assetMode = assets.assetMode;

  // 第 4 层：动作决策层（优先加载训练权重，缺失时显式 fallback）
  const weightDir = options.decisionWeightDir ?? defaultDecisionWeightDir(ROOT);
  let loaded = { ok: false, weightsMode: 'fallback' };
  if (options.loadDecisionWeights === false) {
    console.warn('[MyFriend] weightsMode=fallback: decision weight loading disabled; using deterministic placeholder weights');
  } else {
    loaded = loadDecisionWeights(weightDir);
    if (!loaded.ok) {
      console.warn(`[MyFriend] weightsMode=fallback: decision weights missing at ${weightDir}; using deterministic placeholder weights`);
    }
  }
  const weightsMode = loaded.ok ? 'real' : 'fallback';
  const bodyTransition = new BodyTransitionModel({
    seed: options.seed ?? 13,
    weights: loaded.ok ? loaded.bodyTransition : null,
  });
  const headingModel = new HeadingRidgeModel({ weights: loaded.ok ? loaded.heading : null });
  const basePolicy = new BasePolicyModel({
    seed: 29,
    weights: loaded.ok ? loaded.basePolicy : null,
  });
  const skillSelector = new SkillSelectorModel({
    seed: 71,
    weights: loaded.ok ? loaded.skillSelector : null,
  });
  const ar4Prior = new AR4AngularPrior({ weights: loaded.ok ? loaded.ar4Prior : null });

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

  // 边缘设备主控运行时（零 LLM 依赖，断网可自治）
  const edgeRuntime = new EdgeRuntime({ hub: neuralHub });
  const edgeServer = new EdgeServer({ runtime: edgeRuntime });

  // 解耦的大脑服务（只通过 CommandEnvelope / ReceiptEnvelope 与边缘端通信）
  const brainService = new BrainService({
    llmClient,
    sendToEdge: (env) => edgeRuntime.submitCloud(env),
    getEdgeSnapshot: () => edgeRuntime.getOwnState(),
  });
  edgeRuntime.onReceipt((receipt) => brainService.handleReceipt(receipt));

  // 第 2 层：网关与编排层
  const gateway = new AvatarGateway({
    llmClient,
    motionController,
    telemetry,
    neuralHub,
    needleClient: options.needleClient ?? null,
    ttsAdapter: options.ttsAdapter ?? null,
    idleReleaseMs: options.idleReleaseMs,
    weightsMode,
    assetMode,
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
    edgeRuntime,
    edgeServer,
    brainService,
    vrmBody,
    virtualLamp,
    gateway,
    weightsMode,
    assetMode,
    decisionWeightDir: weightDir,
    motionAssetDir: assets.assetDir,
  };
}

export * from './assets/schema.mjs';
export {
  applyFrameToVRM,
  EMOTION_CHANNELS,
  LIP_SYNC_CHANNELS,
  normalizeLipWeights,
} from './presentation/vrm_adapter.mjs';
export {
  computeAudioFeatures,
  createEmptyLipWeights,
  extractLipWeightsFromEnergy,
} from './presentation/lip_sync.mjs';
export { ExpressionMixer } from './presentation/expression_mixer.mjs';
export {
  parseTaggedSegments,
  StreamingSegmentParser,
} from './semantic/segment_parser.mjs';
export {
  createVirtualTimelineBoundaries,
  EdgeTTSAdapter,
  estimateSpeechDurationMs,
  sanitizeTextForTTS,
} from './tts/edge_tts_adapter.mjs';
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
export { loadDecisionWeights } from './decision/weight_io.mjs';
export { NeuralHub } from './protocol/hub.mjs';
export { ResourceLockManager } from './protocol/lock_manager.mjs';
export { StateStore } from './protocol/state_store.mjs';
export { VRMBodyAdapter, VirtualLampBody } from './protocol/body_adapter.mjs';
export { EdgeRuntime } from './edge/runtime.mjs';
export { EdgeServer } from './edge/server.mjs';
export { BrainService } from './brain/service.mjs';
export { detectSupportContact } from './motion/constraints.mjs';
export { forwardKinematics, footSolePosition, snapRootToGround } from './motion/fk.mjs';
export {
  applyGripPresetToRotations,
  armAndFingerMaskForSide,
  buildFingerGripRotations,
  fingerBonesForSide,
  GRIP_PRESETS,
  solveTwoBoneArmIK,
} from './motion/arm_ik.mjs';
