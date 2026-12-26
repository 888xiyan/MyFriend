/**
 * 第 2 层：网关与编排层 — 本地 HTTP 网关与请求编排。
 *
 * 接口：
 * - GET  /api/health   健康检查与生命周期状态
 * - GET  /api/state    当前姿态摘要与遥测滑窗
 * - POST /api/message  统一入口：默认先走 Needle；空调用且允许时再升级本地模型
 * - POST /api/release  中断当前动作并返回待机底座
 */

import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BONE_NAMES_53,
  EXPECTED_SKELETON_HASH,
  EXPRESSION_ENUM,
  SAMPLE_RATE_HZ,
} from '../assets/schema.mjs';
import { LIP_SYNC_CHANNELS } from '../presentation/vrm_adapter.mjs';
import { createCommandEnvelope } from '../protocol/envelopes.mjs';
import { resolveVRMResources } from '../protocol/body_adapter.mjs';
import { compileNeedleCalls } from '../semantic/needle_compile.mjs';
import { formatProprioception } from '../semantic/proprioception.mjs';
import { callSGLangChat, probeSGLangHealth } from '../semantic/sglang_client.mjs';
import { createVirtualTimelineBoundaries, estimateSpeechDurationMs } from '../tts/edge_tts_adapter.mjs';
import { ActorRegistry } from '../agency/actor_registry.mjs';
import { loadAgencyConfig, loadRoutesConfig } from '../agency/config.mjs';
import { JobDispatcher } from '../agency/dispatcher.mjs';
import { PLATFORM_PRESETS, ResourcePoolManager } from '../agency/pools.mjs';
import { OrderedRouter } from '../agency/router.mjs';
import { buildActorExportZip, getActorExportManifest } from '../agency/zip_export.mjs';
import { sanitizeDialoguePayload, sanitizeIntentPayload } from './firewall.mjs';
import { CommandQueue } from './queue.mjs';
import { LLMProcessLifecycle } from './lifecycle.mjs';
import { StageSessionManager, sampleSparseMotionPatch } from './stage_session.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WEB_DIR = resolve(REPO_ROOT, 'web');
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function bumpPatchVersion(version, existsFn) {
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(String(version ?? '1.0.0'));
  if (!m) {
    let n = 1;
    while (existsFn(`${version}-${n}`)) n += 1;
    return `${version}-${n}`;
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  let patch = Number(m[3]) + 1;
  const suffix = m[4] || '';
  while (existsFn(`${major}.${minor}.${patch}${suffix}`)) {
    patch += 1;
  }
  return `${major}.${minor}.${patch}${suffix}`;
}
const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export class AvatarGateway {
  constructor({ llmClient, motionController, telemetry, neuralHub = null, needleClient = null, ttsAdapter = null, actorVrmPath = null, idleReleaseMs = 5 * 60 * 1000, weightsMode = 'fallback', assetMode = 'fallback' } = {}) {
    this.llmClient = llmClient;
    this.motionController = motionController;
    this.telemetry = telemetry;
    this.neuralHub = neuralHub;
    this.needleClient = needleClient;
    this.ttsAdapter = ttsAdapter;
    this.actorVrmPath = actorVrmPath;
    this.weightsMode = weightsMode;
    this.assetMode = assetMode;
    this.lifecycle = new LLMProcessLifecycle({
      idleReleaseMs,
      onHealth: () => this.llmClient.probeHealth(),
      onWarm: async () => {
        await this.llmClient.warmup();
      },
    });
    this.queue = new CommandQueue({ maxDepth: 8 });
    this.history = [];
    this.slot0History = [];
    this.server = null;
    this.stageSession = new StageSessionManager({ gateway: this });

    // Agency 资源池、多版本花名册与有序路由器（默认自动从配置文件/内置默认值初始化）
    const agencyCfg = loadAgencyConfig();
    const routesCfg = loadRoutesConfig();
    this.agencyConfig = agencyCfg.config;
    this.poolManager = new ResourcePoolManager(agencyCfg.config.pools);
    this.actorRegistry = new ActorRegistry({
      actorsRoot: agencyCfg.actorsRoot,
      allowCustomCode: agencyCfg.config.security.allow_custom_code,
    });
    this.actorRegistry.scan();
    this.router = new OrderedRouter({
      routesConfig: routesCfg.routes,
      poolManager: this.poolManager,
    });
    this.dispatcher = new JobDispatcher({
      actorRegistry: this.actorRegistry,
      poolManager: this.poolManager,
      router: this.router,
    });
  }

  async #ensureLlmReady() {
    try {
      await this.lifecycle.ensureReady();
    } catch (err) {
      if (!this.llmClient.enableRuleFallback) throw err;
    }
  }

  attachNeedleClient(needleClient) {
    this.needleClient = needleClient;
  }

  attachTTSAdapter(ttsAdapter) {
    this.ttsAdapter = ttsAdapter;
  }

  attachActorVrmPath(vrmPath) {
    this.actorVrmPath = vrmPath ? String(vrmPath) : null;
  }

  getActorProfile() {
    const vrmAvailable = Boolean(this.actorVrmPath && existsSync(this.actorVrmPath));
    const ttsProviders = this.ttsAdapter ? [this.ttsAdapter.provider ?? 'edge', 'virtual'] : ['virtual'];
    return {
      schema_version: '1.0',
      actor_id: 'vrm_main',
      vrm_available: vrmAvailable,
      vrm_url: vrmAvailable ? '/api/actor/model.vrm' : null,
      skeleton: {
        sample_rate_hz: SAMPLE_RATE_HZ,
        bone_count: BONE_NAMES_53.length,
        bone_names: [...BONE_NAMES_53],
        skeleton_hash: EXPECTED_SKELETON_HASH,
        coordinate_system: 'right-handed-y-up-meters',
      },
      capabilities: {
        expressions: [...EXPRESSION_ENUM],
        lip_channels: [...LIP_SYNC_CHANNELS],
        tts_providers: ttsProviders,
        supports_partial_patch: true,
        supports_step_loop: true,
        stage_transport: ['http', 'sse'],
      },
    };
  }

  #defaultPlanner() {
    return this.needleClient?.ready ? 'needle' : 'llm';
  }

  #resolveSlowSGLangInstance(actorEntry = null) {
    const boundId = actorEntry?.manifest?.defaults?.bindings?.slow;
    if (boundId) {
      const bound = this.poolManager.getInstance('slow', boundId);
      if (bound && bound.enabled && bound.type === 'openai-compat' && bound.url) return bound;
    }
    const candidates = this.poolManager.listInstances('slow');
    return candidates.find((c) => c.enabled && c.type === 'openai-compat' && c.url) ?? null;
  }

  #buildActorSystemPrompt(actorEntry) {
    const parts = [];
    if (actorEntry?.manifest?.display_name) {
      parts.push(`你的名字是：${actorEntry.manifest.display_name}`);
    }
    const p = actorEntry?.manifest?.profile;
    if (p) {
      const meta = [p.gender && `性别：${p.gender}`, p.personality && `性格：${p.personality}`, p.bio && `简介：${p.bio}`].filter(Boolean);
      if (meta.length) parts.push(meta.join('；'));
    }
    if (actorEntry?.dir) {
      const soulPath = join(actorEntry.dir, 'soul.md');
      const memoryPath = join(actorEntry.dir, 'memory.md');
      if (existsSync(soulPath)) parts.push(`【灵魂设定】\n${readFileSync(soulPath, 'utf8').trim()}`);
      if (existsSync(memoryPath)) parts.push(`【长期记忆】\n${readFileSync(memoryPath, 'utf8').trim()}`);
    }
    parts.push('请用自然简短的中文回复，并在句首带一个表情标签，可选：[exp:neutral] [exp:happy] [exp:excited] [exp:gentle] [exp:shy] [exp:surprised] [exp:thinking] [exp:sad] [exp:worried] [exp:annoyed] [exp:sleepy] [exp:proud]。');
    if (actorEntry?.manifest?.profile?.allow_control === true) {
      parts.push(
        '【动作工具权限已开启】你可以在回复中附加一个动作标签操控身体：' +
        '[act:wave_right]（右臂挥手/打招呼）、[act:wave_left]（左臂挥手）、[act:raise_both]（双手举高欢呼）、[act:idle]（待机归位）、[act:balloon_catch]（跳跃摘气球）。' +
        '需要做动作时请把标签放在句首，例如：[exp:happy][act:wave_right] 你好呀！',
      );
    }
    return parts.join('\n\n');
  }

  #loadActorChatHistory(actorEntry) {
    if (!actorEntry?.dir) return [];
    const file = join(actorEntry.dir, 'chat_history.json');
    if (!existsSync(file)) return [];
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  #saveActorChatHistory(actorEntry, history) {
    if (!actorEntry?.dir) return;
    const file = join(actorEntry.dir, 'chat_history.json');
    const trimmed = Array.isArray(history) ? history.slice(-200) : [];
    writeFileSync(file, JSON.stringify(trimmed, null, 2), 'utf8');
  }

  async #handleSGLangMessage(text, { actorKey = null, scene = null, actorState = null } = {}) {
    const actorEntry = actorKey ? this.actorRegistry.resolve(actorKey) : null;
    const inst = this.#resolveSlowSGLangInstance(actorEntry);
    if (!inst) {
      return { ok: false, error: '未找到可用的 slow openai-compat 资源实例' };
    }
    const acq = await this.poolManager.acquire('slow', inst.id, { wait: true, timeoutMs: inst.timeoutMs });
    if (!acq.ok) {
      return { ok: false, error: `slow/${inst.id} 资源繁忙: ${acq.reason}` };
    }
    try {
      const apiKey = this.poolManager.runtimeSecrets.get(`slow:${inst.id}`) ??
        (inst.apiKeyEnv ? process.env[inst.apiKeyEnv] : null);
      let systemPrompt = this.#buildActorSystemPrompt(actorEntry);
      const ctx = this.#bodyContext(scene, actorState);
      if (ctx) systemPrompt += `\n\n【当前状态】\n${ctx}`;

      const actorHistory = actorEntry ? this.#loadActorChatHistory(actorEntry) : [];
      const promptMessages = actorEntry
        ? actorHistory.slice(-6).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: String(m.text ?? m.content ?? ''),
        }))
        : this.history.slice(-8);

      const result = await callSGLangChat({
        baseUrl: inst.url,
        model: inst.model || 'Qwen3.5-2B-FP8',
        apiKey,
        systemPrompt,
        messages: promptMessages,
        userText: text,
        timeoutMs: inst.timeoutMs,
      });

      const allowControl = actorEntry?.manifest?.profile?.allow_control === true;
      const effectiveAction = allowControl ? (result.action ?? null) : null;
      let motionPatch = null;
      if (effectiveAction && this.motionController && typeof this.motionController.step === 'function') {
        const actionMap = {
          wave_right: { key: 'right-挥手', mask: ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'] },
          wave_left: { key: 'left-挥手', mask: ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand'] },
          raise_both: { key: 'right-向上举过头部', mask: ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'] },
        };
        const mapped = actionMap[effectiveAction];
        if (mapped) {
          motionPatch = sampleSparseMotionPatch(this.motionController, mapped.key, mapped.mask, {
            frameCount: 24,
            includeRootPos: false,
          });
        }
      }

      this.motionController.setExpression?.(result.expression);
      this.#pushTurn(text, result.reply);
      if (actorEntry) {
        const now = Date.now();
        const nextHistory = [
          ...this.#loadActorChatHistory(actorEntry),
          { role: 'user', text, at: now },
          { role: 'actor', text: result.reply, expression: result.expression, action: effectiveAction, at: now },
        ];
        this.#saveActorChatHistory(actorEntry, nextHistory);
      }
      acq.lease.release({ latencyMs: result.latencyMs });
      return {
        ok: true,
        operation: effectiveAction ? 'command' : 'chat',
        base: { switchBase: false, state: 'chat', intensity: 0.45, rest: false },
        intents: [],
        actions: effectiveAction ? [effectiveAction] : [],
        action: effectiveAction,
        motion: motionPatch,
        expression: result.expression,
        gesture: allowControl ? result.gesture : 'none',
        allow_control: allowControl,
        engagement: 'continuous',
        reply: result.reply,
        model: result.model,
        slowInstance: inst.id,
        latencyMs: result.latencyMs,
        slot0Source: 'sglang',
        slot1Called: true,
      };
    } catch (err) {
      acq.lease.release({ error: err?.message ?? String(err) });
      return { ok: false, error: err?.message ?? String(err), slot0Source: 'sglang', slowInstance: inst.id };
    }
  }

  /** 核心消息编排 */
  async handleMessage(text, { interrupt = false, planner = null, connectLlm = true, scene = null, actorState = null } = {}) {
    const mode = planner === 'llm' || planner === 'needle' ? planner : this.#defaultPlanner();
    if (mode === 'needle') {
      return this.#handleNeedleMessage(text, { interrupt, connectLlm: connectLlm !== false, scene, actorState });
    }
    return this.#handleLlmMessage(text, { interrupt, scene, actorState });
  }

  async #handleNeedleMessage(text, { interrupt = false, connectLlm = true, scene = null, actorState = null } = {}) {
    const myEpoch = interrupt ? this.queue.interrupt() : this.queue.epoch;
    if (!this.needleClient?.ready) {
      if (connectLlm) return this.#handleLlmMessage(text, { interrupt: false, epoch: myEpoch, scene, actorState });
      return {
        ok: false,
        error: this.needleClient?.lastError || 'Needle worker is not ready',
        planner: 'needle',
        slot0Source: 'needle',
        slot1Called: false,
      };
    }

    let needleResp;
    try {
      needleResp = await this.needleClient.complete(text);
    } catch (err) {
      if (connectLlm) return this.#handleLlmMessage(text, { interrupt: false, epoch: myEpoch, scene, actorState });
      return {
        ok: false,
        error: err?.message ?? String(err),
        planner: 'needle',
        slot0Source: 'needle',
        slot1Called: false,
      };
    }

    if (this.queue.isStale(myEpoch)) {
      return { aborted: true, reason: 'superseded by newer command' };
    }

    const compiled = compileNeedleCalls(needleResp.calls);
    const needleMeta = {
      planner: 'needle',
      needleMs: needleResp.ms ?? null,
      needleCalls: needleResp.calls ?? [],
      needleHeld: needleResp.held ?? [],
      needleReasoning: needleResp.reasoning ?? null,
    };

    if (!compiled.hit) {
      if (connectLlm) {
        const llmResult = await this.#handleLlmMessage(text, { interrupt, epoch: myEpoch, scene, actorState });
        return { ...llmResult, ...needleMeta, escalated: true, planner: 'llm' };
      }
      const reply = '这句需要本地模型处理。当前未连接本地模型。';
      this.#pushTurn(text, reply);
      return {
        ok: true,
        operation: 'chat',
        base: { switchBase: false, state: 'chat', intensity: 0.45, rest: false },
        intents: [],
        actions: [],
        expression: this.motionController.currentExpression,
        gesture: 'none',
        engagement: 'short',
        reply,
        slot0Source: 'needle',
        slot1Called: false,
        queuedActions: 0,
        escalated: false,
        ...needleMeta,
      };
    }

    return this.#executeNeedlePlan(text, compiled, needleMeta, { interrupt });
  }

  async #executeNeedlePlan(text, compiled, needleMeta, { interrupt = false } = {}) {
    const intentCheck = sanitizeIntentPayload({
      operation: compiled.operation,
      base: compiled.base,
      intents: compiled.intents,
    });
    if (!intentCheck.ok) {
      return { ok: false, error: intentCheck.reason, ...needleMeta };
    }

    const { operation, base, intents } = intentCheck.value;
    this.motionController.isResting = base.rest;
    this.motionController.activityIntensity = base.intensity;
    const baseOut = {
      ...base,
      state: base.rest ? 'idle' : base.intensity > 0.7 ? 'activity' : 'chat',
    };

    if (operation === 'release') {
      let receipts = [];
      if (this.neuralHub) {
        const env = createCommandEnvelope({
          epoch: this.neuralHub.epoch,
          priority: 'user_interrupt',
          source: 'reflex',
          target_body: 'vrm_main',
          resources: ['body.whole'],
          operation: 'release',
          ttl_ms: 500,
          idempotent: true,
          payload: { action: 'release' },
        });
        const { receipt, preemptedReceipts } = this.neuralHub.dispatch(env);
        receipts = [receipt, ...preemptedReceipts];
      } else {
        this.motionController.releaseAction();
        this.motionController.isSpeaking = false;
        this.motionController.setExpression('neutral');
      }
      this.#rememberIntent(text, compiled);
      this.#pushTurn(text, compiled.reply);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents: [],
        actions: [],
        receipts,
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        reply: compiled.reply,
        slot0Source: 'needle',
        slot1Called: false,
        queuedActions: 0,
        escalated: false,
        ...needleMeta,
      };
    }

    this.motionController.isSpeaking = false;
    const receipts = [];
    const acceptedActions = [];
    for (const act of intents) {
      this.queue.enqueue(act);
      if (this.neuralHub) {
        const env = createCommandEnvelope({
          epoch: this.neuralHub.epoch,
          priority: interrupt ? 'user_interrupt' : 'normal',
          source: 'reflex',
          target_body: 'vrm_main',
          resources: resolveVRMResources(act.side),
          operation: 'command',
          ttl_ms: Math.max(2000, Math.round((act.hold || 0) * 1000)),
          payload: { ...act, hold_ms: Math.round((act.hold || 0) * 1000) },
        });
        const { receipt, preemptedReceipts } = this.neuralHub.dispatch(env);
        receipts.push(receipt, ...preemptedReceipts);
        if (receipt.status === 'accepted') acceptedActions.push(act.actionKey);
      } else {
        this.motionController.triggerAction({ actionKey: act.actionKey, intent: act });
        acceptedActions.push(act.actionKey);
      }
    }

    let lamp = null;
    if (compiled.lamp && this.neuralHub) {
      const env = createCommandEnvelope({
        epoch: this.neuralHub.epoch,
        priority: 'normal',
        source: 'reflex',
        target_body: 'lamp_living',
        resources: ['device.power'],
        operation: 'command',
        ttl_ms: 1000,
        idempotent: true,
        payload: { action: compiled.lamp.power === 'on' ? 'turn_on' : 'turn_off' },
      });
      const { receipt, preemptedReceipts } = this.neuralHub.dispatch(env);
      receipts.push(receipt, ...preemptedReceipts);
      lamp = {
        body: 'lamp_living',
        power: compiled.lamp.power,
        status: receipt.status,
      };
    }

    const blocked = Boolean(this.neuralHub && intents.length && acceptedActions.length === 0);
    const reply = blocked ? '当前动作还在执行，这句没有执行成功。' : compiled.reply;
    this.#rememberIntent(text, compiled);
    this.#pushTurn(text, reply);
    return {
      ok: true,
      operation: 'command',
      base: baseOut,
      intents,
      receipts,
      expression: this.motionController.currentExpression,
      gesture: 'none',
      engagement: 'short',
      reply,
      slot0Source: 'needle',
      slot1Called: false,
      actions: acceptedActions,
      lamp,
      escalated: false,
      ...needleMeta,
    };
  }

  releaseNow() {
    this.queue.interrupt();
    let receipts = [];
    if (this.neuralHub) {
      const env = createCommandEnvelope({
        epoch: this.neuralHub.epoch,
        priority: 'user_interrupt',
        source: 'reflex',
        target_body: 'vrm_main',
        resources: ['body.whole'],
        operation: 'release',
        ttl_ms: 500,
        idempotent: true,
        payload: { action: 'release' },
      });
      const dispatched = this.neuralHub.dispatch(env);
      receipts = [dispatched.receipt, ...dispatched.preemptedReceipts];
    } else {
      this.motionController.releaseAction();
    }
    this.motionController.isSpeaking = false;
    this.motionController.setExpression('neutral');
    return receipts;
  }

  /** Slot 0 必经，指令模式绝不调 Slot 1 */
  async #handleLlmMessage(text, { interrupt = false, epoch = null, scene = null, actorState = null } = {}) {
    await this.#ensureLlmReady();
    const myEpoch = epoch ?? (interrupt ? this.queue.interrupt() : this.queue.epoch);

    const intentResp = await this.llmClient.planIntent(text, this.slot0History, this.#bodyContext(scene, actorState));
    if (this.queue.isStale(myEpoch)) {
      return { aborted: true, reason: 'superseded by newer command' };
    }

    const intentCheck = sanitizeIntentPayload(intentResp.result);
    if (!intentCheck.ok) {
      return { ok: false, error: intentCheck.reason };
    }
    const { operation, base, intents } = intentCheck.value;

    // 同步底座状态偏好
    this.motionController.isResting = base.rest;
    this.motionController.activityIntensity = base.intensity;
    const baseOut = {
      ...base,
      state: base.rest ? 'idle' : base.intensity > 0.7 ? 'activity' : 'chat',
    };

    if (operation === 'release') {
      let receipts = [];
      if (this.neuralHub) {
        const env = createCommandEnvelope({
          epoch: this.neuralHub.epoch,
          priority: 'user_interrupt',
          source: 'brain',
          target_body: 'vrm_main',
          resources: ['body.whole'],
          operation: 'release',
          ttl_ms: 500,
          idempotent: true,
          payload: { action: 'release' },
        });
        const { receipt, preemptedReceipts } = this.neuralHub.dispatch(env);
        receipts = [receipt, ...preemptedReceipts];
      } else {
        this.motionController.releaseAction();
        this.motionController.isSpeaking = false;
        this.motionController.setExpression('neutral');
      }
      this.#pushSlot0History(text, intentCheck.value);
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents: [],
        actions: [],
        receipts,
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        queuedActions: 0,
      };
    }

    if (operation === 'command') {
      // 指令模式：严格不调用 Slot 1；经 NeuralHub 统一信封与层级资源锁仲裁
      this.motionController.isSpeaking = false;
      const receipts = [];
      const acceptedActions = [];
      for (const act of intents) {
        this.queue.enqueue(act);
        if (this.neuralHub) {
          const env = createCommandEnvelope({
            epoch: this.neuralHub.epoch,
            priority: interrupt ? 'user_interrupt' : 'normal',
            source: 'brain',
            target_body: 'vrm_main',
            resources: resolveVRMResources(act.side),
            operation: 'command',
            ttl_ms: Math.max(2000, Math.round((act.hold || 0) * 1000)),
            payload: { ...act, hold_ms: Math.round((act.hold || 0) * 1000) },
          });
          const { receipt, preemptedReceipts } = this.neuralHub.dispatch(env);
          receipts.push(receipt, ...preemptedReceipts);
          if (receipt.status === 'accepted') {
            acceptedActions.push(act.actionKey);
          }
        } else {
          this.motionController.triggerAction({ actionKey: act.actionKey, intent: act });
          acceptedActions.push(act.actionKey);
        }
      }
      this.#pushSlot0History(text, intentCheck.value);
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents,
        receipts,
        expression: this.motionController.currentExpression,
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        actions: acceptedActions,
      };
    }

    if (operation === 'unsupported') {
      this.#pushSlot0History(text, intentCheck.value);
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents: [],
        actions: [],
        expression: this.motionController.currentExpression,
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        reply: '这个动作暂时还不在我的动作库里哦。',
      };
    }

    // operation === 'chat'：仅此时调用 Slot 1 生成中文回复、13 种情绪与挥手开关
    const dlgResp = await this.llmClient.generateDialogue(text, this.history, this.#bodyContext(scene, actorState));
    if (this.queue.isStale(myEpoch)) {
      return { aborted: true, reason: 'superseded by newer command' };
    }
    const dlgCheck = sanitizeDialoguePayload(dlgResp.result);
    const dlg = dlgCheck.value;

    this.motionController.isSpeaking = true;
    this.motionController.setExpression(dlg.expression);
    const chatIntents = [];
    if (dlg.gesture === 'left_wave') {
      const waveIntent = {
        actionKey: 'left-挥手',
        part: 'arm',
        side: 'left',
        action: '挥手',
        height: 'mid',
        amplitude: 0.85,
        speed: 1.0,
        hold: 0,
        delay: 0,
      };
      this.motionController.triggerAction({ actionKey: waveIntent.actionKey, intent: waveIntent });
      chatIntents.push(waveIntent);
    } else if (dlg.gesture === 'right_wave') {
      const waveIntent = {
        actionKey: 'right-挥手',
        part: 'arm',
        side: 'right',
        action: '挥手',
        height: 'mid',
        amplitude: 0.85,
        speed: 1.0,
        hold: 0,
        delay: 0,
      };
      this.motionController.triggerAction({ actionKey: waveIntent.actionKey, intent: waveIntent });
      chatIntents.push(waveIntent);
    }

    this.#pushSlot0History(text, intentCheck.value);
    this.#pushHistory('user', text);
    this.#pushHistory('assistant', dlg.reply);

    return {
      ok: true,
      operation: 'chat',
      base: baseOut,
      intents: chatIntents,
      actions: chatIntents.map((a) => a.actionKey),
      slot0Source: intentResp.source,
      slot1Called: true,
      slot1Source: dlgResp.source,
      ...dlg,
    };
  }

  #pushHistory(role, content) {
    this.history.push({ role, content });
    if (this.history.length > 16) this.history = this.history.slice(-16);
  }

  #pushTurn(user, assistant) {
    this.#pushHistory('user', user);
    if (assistant) this.#pushHistory('assistant', assistant);
  }

  #rememberIntent(text, compiled) {
    this.#pushSlot0History(text, {
      operation: compiled.operation,
      base: compiled.base,
      intents: compiled.intents,
    });
  }

  #bodyContext(scene = null, actorState = null) {
    const snapshot = this.neuralHub ? this.neuralHub.snapshot() : null;
    if (!snapshot && !scene && !actorState) return '';
    return formatProprioception(snapshot, { scene, actorState });
  }

  #pushSlot0History(text, intent) {
    this.slot0History.push({ role: 'user', content: text });
    this.slot0History.push({
      role: 'assistant',
      content: JSON.stringify({
        operation: intent.operation,
        base: intent.base,
        intents: (intent.intents ?? []).map((item) => ({
          part: item.part,
          side: item.side,
          action: item.action,
          height: item.height,
          amplitude: item.amplitude,
          speed: item.speed,
          hold: item.hold,
          delay: item.delay,
        })),
      }),
    });
    if (this.slot0History.length > 8) this.slot0History = this.slot0History.slice(-8);
  }

  /** 启动本地 HTTP 服务（默认端口 8769，与演示页及 docs 契约统一） */
  startServer({ host = '127.0.0.1', port = 8769 } = {}) {
    this.server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-session-token');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      try {
        const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && pathname === '/api/health') {
          let llama = this.lifecycle.lastHealth;
          try {
            llama = await this.llmClient.probeHealth();
            this.lifecycle.lastHealth = llama;
          } catch (err) {
            llama = { ok: false, error: err?.message ?? String(err) };
          }
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            llmState: this.lifecycle.state,
            llamaServer: this.llmClient.baseUrl,
            llama,
            fallbackEnabled: this.llmClient.enableRuleFallback,
            weightsMode: this.weightsMode,
            assetMode: this.assetMode,
            planner: this.#defaultPlanner(),
            needle: this.needleClient ? this.needleClient.snapshot() : { ready: false },
            tts: this.ttsAdapter ? this.ttsAdapter.snapshot() : { provider: 'none', ready: false },
            lifecycle: this.lifecycle.snapshot(),
            metrics: this.llmClient.snapshotMetrics(),
          }));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/actors') {
          const actors = this.actorRegistry.list().map((a) => {
            const full = this.actorRegistry.get(a.key);
            const vrmRel = full?.manifest?.assets?.vrm ?? 'avatar.vrm';
            const hasVrm = Boolean(full?.dir && existsSync(join(full.dir, vrmRel)));
            const avatarRel = full?.manifest?.assets?.avatar ?? 'avatar.png';
            const hasAvatar = Boolean(full?.dir && existsSync(join(full.dir, avatarRel)));
            return {
              ...a,
              vrm_available: hasVrm,
              vrm_url: hasVrm ? `/api/actors/${encodeURIComponent(a.actor_id)}/${encodeURIComponent(a.version)}/model.vrm` : null,
              avatar_url: hasAvatar ? `/api/actors/${encodeURIComponent(a.actor_id)}/${encodeURIComponent(a.version)}/avatar` : null,
              profile: full?.manifest?.profile ?? { gender: '', personality: '', bio: '' },
              defaults: full?.manifest?.defaults ?? {},
              bindings: full?.manifest?.defaults?.bindings ?? {},
              display_name: a.display_name,
            };
          });
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, actors }));
          return;
        }
        if (req.method === 'GET' && pathname.startsWith('/api/actors/') && pathname.endsWith('/export-manifest')) {
          const rest = pathname.slice('/api/actors/'.length, -'/export-manifest'.length);
          const [rawId, rawVer] = rest.split('/');
          const entry = this.actorRegistry.get(`${decodeURIComponent(rawId ?? '')}@${decodeURIComponent(rawVer ?? '')}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'actor not found' }));
            return;
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, key: entry.key, groups: getActorExportManifest(entry) }));
          return;
        }
        if (req.method === 'POST' && pathname.startsWith('/api/actors/') && pathname.endsWith('/export')) {
          const rest = pathname.slice('/api/actors/'.length, -'/export'.length);
          const [rawId, rawVer] = rest.split('/');
          const entry = this.actorRegistry.get(`${decodeURIComponent(rawId ?? '')}@${decodeURIComponent(rawVer ?? '')}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'actor not found' }));
            return;
          }
          const body = await readJsonBody(req);
          const include = Array.isArray(body.include) ? body.include : [];
          if (include.length === 0) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: '请至少勾选一项要导出的内容' }));
            return;
          }
          const { filename, buffer } = buildActorExportZip(entry, include);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Content-Length': String(buffer.length),
          });
          res.end(buffer);
          return;
        }
        if (req.method === 'GET' && pathname.startsWith('/api/actors/') && pathname.endsWith('/avatar')) {
          const rest = pathname.slice('/api/actors/'.length, -'/avatar'.length);
          const [rawId, rawVer] = rest.split('/');
          const entry = this.actorRegistry.get(`${decodeURIComponent(rawId ?? '')}@${decodeURIComponent(rawVer ?? '')}`);
          const rel = entry?.manifest?.assets?.avatar ?? 'avatar.png';
          const file = entry?.dir ? resolve(entry.dir, rel) : null;
          if (!entry || !file || !existsSync(file) || !file.startsWith(resolve(entry.dir) + '/')) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'avatar not found' }));
            return;
          }
          const mime = STATIC_MIME[extname(file).toLowerCase()] ?? 'image/png';
          const stat = statSync(file);
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': String(stat.size) });
          createReadStream(file).pipe(res);
          return;
        }
        if (req.method === 'PATCH' && pathname.startsWith('/api/actors/') && pathname.endsWith('/profile')) {
          const rest = pathname.slice('/api/actors/'.length, -'/profile'.length);
          const [rawId, rawVer] = rest.split('/');
          const actorId = decodeURIComponent(rawId ?? '');
          const version = decodeURIComponent(rawVer ?? '');
          const entry = this.actorRegistry.get(`${actorId}@${version}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: `actor not found: ${actorId}@${version}` }));
            return;
          }
          const body = await readJsonBody(req);
          if (!entry.manifest.profile) entry.manifest.profile = {};
          if (typeof body.display_name === 'string' && body.display_name.trim()) {
            entry.manifest.display_name = body.display_name.trim();
            entry.display_name = entry.manifest.display_name;
          }
          for (const field of ['gender', 'personality', 'bio']) {
            if (body[field] !== undefined) entry.manifest.profile[field] = String(body[field] ?? '');
          }
          if (body.avatar_base64 && typeof body.avatar_base64 === 'string') {
            const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(body.avatar_base64);
            const rawB64 = match ? match[2] : body.avatar_base64;
            const ext = match && match[1].includes('jpeg') ? 'jpg' : (match && match[1].includes('svg') ? 'svg' : 'png');
            const avatarRel = `avatar.${ext}`;
            if (!entry.manifest.assets) entry.manifest.assets = {};
            entry.manifest.assets.avatar = avatarRel;
            writeFileSync(join(entry.dir, avatarRel), Buffer.from(rawB64, 'base64'));
          }
          writeFileSync(join(entry.dir, 'actor.json'), JSON.stringify(entry.manifest, null, 2), 'utf8');
          const avatarRel = entry.manifest?.assets?.avatar ?? 'avatar.png';
          const hasAvatar = existsSync(join(entry.dir, avatarRel));
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            key: entry.key,
            display_name: entry.manifest.display_name,
            profile: entry.manifest.profile,
            avatar_url: hasAvatar ? `/api/actors/${encodeURIComponent(actorId)}/${encodeURIComponent(version)}/avatar?t=${Date.now()}` : null,
          }));
          return;
        }
        if (req.method === 'POST' && pathname.startsWith('/api/actors/') && pathname.endsWith('/clone')) {
          const rest = pathname.slice('/api/actors/'.length, -'/clone'.length);
          const [rawId, rawVer] = rest.split('/');
          const actorId = decodeURIComponent(rawId ?? '');
          const version = decodeURIComponent(rawVer ?? '');
          const entry = this.actorRegistry.get(`${actorId}@${version}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: `actor not found: ${actorId}@${version}` }));
            return;
          }
          const newVersion = bumpPatchVersion(version, (v) => Boolean(this.actorRegistry.get(`${actorId}@${v}`)));
          const newDir = resolve(this.actorRegistry.actorsRoot, actorId, newVersion);
          const rootPrefix = resolve(this.actorRegistry.actorsRoot) + '/';
          if (!newDir.startsWith(rootPrefix)) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: '非法路径' }));
            return;
          }
          cpSync(entry.dir, newDir, { recursive: true });
          const nextManifest = structuredClone(entry.manifest);
          nextManifest.version = newVersion;
          writeFileSync(join(newDir, 'actor.json'), JSON.stringify(nextManifest, null, 2), 'utf8');
          this.actorRegistry.scan();
          const saved = this.actorRegistry.get(`${actorId}@${newVersion}`);
          res.writeHead(201);
          res.end(JSON.stringify({
            ok: true,
            actor: {
              key: saved.key,
              actor_id: saved.actor_id,
              version: saved.version,
              display_name: saved.display_name,
              health: saved.health,
              work_state: saved.work_state,
            },
          }));
          return;
        }
        if ((req.method === 'GET' || req.method === 'DELETE') && pathname.startsWith('/api/actors/') && pathname.endsWith('/chat')) {
          const rest = pathname.slice('/api/actors/'.length, -'/chat'.length);
          const [rawId, rawVer] = rest.split('/');
          const entry = this.actorRegistry.get(`${decodeURIComponent(rawId ?? '')}@${decodeURIComponent(rawVer ?? '')}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'actor not found' }));
            return;
          }
          if (req.method === 'DELETE') {
            this.#saveActorChatHistory(entry, []);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, key: entry.key, messages: [] }));
            return;
          }
          const messages = this.#loadActorChatHistory(entry);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, key: entry.key, messages }));
          return;
        }
        if ((req.method === 'GET' || req.method === 'PUT') && pathname.startsWith('/api/actors/') && pathname.endsWith('/mind')) {
          const rest = pathname.slice('/api/actors/'.length, -'/mind'.length);
          const [rawId, rawVer] = rest.split('/');
          const actorId = decodeURIComponent(rawId ?? '');
          const version = decodeURIComponent(rawVer ?? '');
          const entry = this.actorRegistry.get(`${actorId}@${version}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: `actor not found: ${actorId}@${version}` }));
            return;
          }
          const soulPath = join(entry.dir, 'soul.md');
          const memoryPath = join(entry.dir, 'memory.md');
          if (req.method === 'GET') {
            const soul = existsSync(soulPath) ? readFileSync(soulPath, 'utf8') : '';
            const memory = existsSync(memoryPath) ? readFileSync(memoryPath, 'utf8') : '';
            const allowControl = entry.manifest?.profile?.allow_control === true;
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, key: entry.key, soul, memory, allow_control: allowControl }));
            return;
          }
          const body = await readJsonBody(req);
          if (body.soul !== undefined) writeFileSync(soulPath, String(body.soul ?? ''), 'utf8');
          if (body.memory !== undefined) writeFileSync(memoryPath, String(body.memory ?? ''), 'utf8');
          if (typeof body.allow_control === 'boolean') {
            if (!entry.manifest.profile) entry.manifest.profile = {};
            entry.manifest.profile.allow_control = body.allow_control;
            writeFileSync(join(entry.dir, 'actor.json'), JSON.stringify(entry.manifest, null, 2), 'utf8');
          }
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            key: entry.key,
            allow_control: entry.manifest?.profile?.allow_control === true,
          }));
          return;
        }
        if (req.method === 'PATCH' && pathname.startsWith('/api/actors/') && pathname.endsWith('/bindings')) {
          const rest = pathname.slice('/api/actors/'.length, -'/bindings'.length);
          const [rawId, rawVer] = rest.split('/');
          const actorId = decodeURIComponent(rawId ?? '');
          const version = decodeURIComponent(rawVer ?? '');
          const entry = this.actorRegistry.get(`${actorId}@${version}`);
          if (!entry) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: `actor not found: ${actorId}@${version}` }));
            return;
          }
          const body = await readJsonBody(req);
          const bindings = { ...(entry.manifest?.defaults?.bindings ?? {}) };
          for (const poolName of ['fast', 'slow', 'tts', 'encoder']) {
            if (body[poolName] === undefined) continue;
            bindings[poolName] = body[poolName] ? String(body[poolName]).trim() : null;
          }
          if (!entry.manifest.defaults) entry.manifest.defaults = {};
          entry.manifest.defaults.bindings = bindings;
          if (entry.dir && existsSync(join(entry.dir, 'actor.json'))) {
            writeFileSync(join(entry.dir, 'actor.json'), JSON.stringify(entry.manifest, null, 2), 'utf8');
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, key: entry.key, bindings }));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/actors/upload') {
          const body = await readJsonBody(req);
          const actorId = String(body.actor_id ?? '').trim();
          const version = String(body.version ?? '1.0.0').trim();
          if (!SAFE_ID_RE.test(actorId) || !SAFE_ID_RE.test(version)) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: 'actor_id 和 version 仅支持字母、数字、点、短横线、下划线' }));
            return;
          }
          const targetDir = resolve(this.actorRegistry.actorsRoot, actorId, version);
          const rootPrefix = resolve(this.actorRegistry.actorsRoot) + '/';
          if (!targetDir.startsWith(rootPrefix)) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: '非法路径' }));
            return;
          }
          const existing = this.actorRegistry.get(`${actorId}@${version}`);
          if (existing && existing.work_state === 'working') {
            res.writeHead(409);
            res.end(JSON.stringify({ ok: false, error: `演员 ${actorId}@${version} 正在工作中，禁止热覆盖` }));
            return;
          }
          mkdirSync(targetDir, { recursive: true });
          const manifest = {
            schema_version: '1.0',
            actor_id: actorId,
            version,
            display_name: String(body.display_name ?? actorId).trim() || actorId,
            skeleton_hash: String(body.skeleton_hash ?? EXPECTED_SKELETON_HASH).trim(),
            sample_rate_hz: Number(body.sample_rate_hz ?? SAMPLE_RATE_HZ),
            assets: {
              vrm: 'avatar.vrm',
              motion_manifest: 'motion/manifest.json',
              decision_weights: 'decision/',
              ik_profile: 'ik/profile.json',
            },
            intent_parser: body.intent_parser && typeof body.intent_parser === 'object'
              ? body.intent_parser
              : { mode: 'pool', pool_id: 'det-24d' },
            defaults: {
              tts_voice: String(body.tts_voice ?? 'zh-CN-XiaoxiaoNeural').trim(),
              preferred_tags: Array.isArray(body.preferred_tags) ? body.preferred_tags : ['local'],
            },
            capabilities: {
              actions: Array.isArray(body.actions) ? body.actions : ['raise_arm', 'wave', 'release_pose'],
              expressions: 13,
              lip_sync: true,
              ik: {
                enabled: true,
                primitives: ['reach', 'grasp', 'release', 'look_at', 'jump_catch'],
                grip_presets: ['cylinder', 'pinch', 'power', 'ball', 'open'],
              },
            },
          };
          writeFileSync(join(targetDir, 'actor.json'), JSON.stringify(manifest, null, 2), 'utf8');
          if (body.vrm_base64 && typeof body.vrm_base64 === 'string') {
            const cleanB64 = body.vrm_base64.includes(',') ? body.vrm_base64.split(',')[1] : body.vrm_base64;
            writeFileSync(join(targetDir, 'avatar.vrm'), Buffer.from(cleanB64, 'base64'));
          }
          if (body.ik_profile && typeof body.ik_profile === 'object') {
            mkdirSync(join(targetDir, 'ik'), { recursive: true });
            writeFileSync(join(targetDir, 'ik/profile.json'), JSON.stringify(body.ik_profile, null, 2), 'utf8');
          }
          this.actorRegistry.scan();
          const saved = this.actorRegistry.get(`${actorId}@${version}`);
          const vrmExists = existsSync(join(targetDir, 'avatar.vrm'));
          res.writeHead(201);
          res.end(JSON.stringify({
            ok: true,
            actor: {
              key: saved.key,
              actor_id: saved.actor_id,
              version: saved.version,
              display_name: saved.display_name,
              health: saved.health,
              work_state: saved.work_state,
              checks: saved.checks,
              vrm_available: vrmExists,
              vrm_url: vrmExists ? `/api/actors/${encodeURIComponent(actorId)}/${encodeURIComponent(version)}/model.vrm` : null,
            },
          }));
          return;
        }
        if (req.method === 'GET' && pathname.startsWith('/api/actors/') && pathname.endsWith('/model.vrm')) {
          const rest = pathname.slice('/api/actors/'.length, -'/model.vrm'.length);
          const [rawId, rawVer] = rest.split('/');
          const actorId = decodeURIComponent(rawId ?? '');
          const version = decodeURIComponent(rawVer ?? '');
          const entry = this.actorRegistry.get(`${actorId}@${version}`);
          const vrmRel = entry?.manifest?.assets?.vrm ?? 'avatar.vrm';
          const vrmFile = entry?.dir ? resolve(entry.dir, vrmRel) : null;
          if (!entry || !vrmFile || !existsSync(vrmFile) || !vrmFile.startsWith(resolve(entry.dir) + '/')) {
            res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'actor VRM not found' }));
            return;
          }
          const stat = statSync(vrmFile);
          res.writeHead(200, {
            'Content-Type': 'model/gltf-binary',
            'Content-Length': String(stat.size),
          });
          createReadStream(vrmFile).pipe(res);
          return;
        }
        if (req.method === 'GET' && pathname === '/api/pools/health') {
          const inst = this.#resolveSlowSGLangInstance();
          let sglang = { ok: false, error: 'no enabled slow openai-compat instance' };
          if (inst) {
            try {
              const apiKey = this.poolManager.runtimeSecrets.get(`slow:${inst.id}`) ??
                (inst.apiKeyEnv ? process.env[inst.apiKeyEnv] : null);
              sglang = { id: inst.id, ...(await probeSGLangHealth({ baseUrl: inst.url, apiKey })) };
            } catch (err) {
              sglang = { ok: false, id: inst.id, error: err?.message ?? String(err) };
            }
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, sglang }));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/pools/presets') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, presets: PLATFORM_PRESETS }));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/pools') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, pools: this.poolManager.snapshot() }));
          return;
        }
        if (req.method === 'POST' && pathname.startsWith('/api/pools/')) {
          const poolName = decodeURIComponent(pathname.slice('/api/pools/'.length).split('/')[0] ?? '');
          const body = await readJsonBody(req);
          const added = this.poolManager.addInstance(poolName, body);
          res.writeHead(added.status ?? (added.ok ? 201 : 400));
          res.end(JSON.stringify(added));
          return;
        }
        if (req.method === 'PATCH' && pathname.startsWith('/api/pools/')) {
          const rest = pathname.slice('/api/pools/'.length);
          const [poolName, instId] = rest.split('/');
          const body = await readJsonBody(req);
          const updated = this.poolManager.updateInstance(decodeURIComponent(poolName ?? ''), decodeURIComponent(instId ?? ''), body);
          res.writeHead(updated.ok ? 200 : 404);
          res.end(JSON.stringify(updated));
          return;
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/pools/')) {
          const rest = pathname.slice('/api/pools/'.length);
          const [poolName, instId] = rest.split('/');
          const removed = this.poolManager.removeInstance(decodeURIComponent(poolName ?? ''), decodeURIComponent(instId ?? ''));
          res.writeHead(removed.status ?? (removed.ok ? 200 : 400));
          res.end(JSON.stringify(removed));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/jobs') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, jobs: this.dispatcher.listJobs() }));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/jobs') {
          const body = await readJsonBody(req);
          const result = await this.dispatcher.createJob(body);
          res.writeHead(result.status ?? (result.ok ? 201 : 400));
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && pathname.startsWith('/api/jobs/') && pathname.endsWith('/heartbeat')) {
          const jobId = pathname.slice('/api/jobs/'.length, -'/heartbeat'.length);
          const result = this.dispatcher.heartbeatJob(jobId);
          res.writeHead(result.ok ? 200 : 404);
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/jobs/')) {
          const jobId = pathname.slice('/api/jobs/'.length);
          const result = await this.dispatcher.releaseJob(jobId, 'caller_destroy');
          res.writeHead(result.status ?? (result.ok ? 200 : 404));
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/route/explain') {
          const body = await readJsonBody(req);
          res.writeHead(200);
          res.end(JSON.stringify(this.router.explain(body)));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/actor') {
          res.writeHead(200);
          res.end(JSON.stringify(this.getActorProfile()));
          return;
        }
        if (req.method === 'GET' && pathname === '/api/actor/model.vrm') {
          if (!this.actorVrmPath || !existsSync(this.actorVrmPath)) {
            if (req.method === 'GET' && !pathname.startsWith('/api/')) {
          const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
          const filePath = resolve(WEB_DIR, rel);
          if (filePath.startsWith(WEB_DIR + '/') && existsSync(filePath) && statSync(filePath).isFile()) {
            const mime = STATIC_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
            const stat = statSync(filePath);
            res.writeHead(200, { 'Content-Type': mime, 'Content-Length': String(stat.size) });
            createReadStream(filePath).pipe(res);
            return;
          }
        }
        res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'ACTOR_VRM_PATH not configured or file missing' }));
            return;
          }
          const stat = statSync(this.actorVrmPath);
          res.writeHead(200, {
            'Content-Type': 'model/gltf-binary',
            'Content-Length': String(stat.size),
          });
          createReadStream(this.actorVrmPath).pipe(res);
          return;
        }
        if (req.method === 'GET' && pathname === '/api/state') {
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            expression: this.motionController.currentExpression,
            queueDepth: this.queue.size,
            telemetry: this.telemetry.snapshot(),
            snapshot: this.neuralHub ? this.neuralHub.snapshot() : null,
            weightsMode: this.weightsMode,
            assetMode: this.assetMode,
          }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/snapshot') {
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            snapshot: this.neuralHub ? this.neuralHub.snapshot() : null,
          }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/bodies') {
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            bodies: this.neuralHub ? this.neuralHub.listManifests() : [],
          }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/command') {
          const body = await readJsonBody(req);
          if (!this.neuralHub) {
            res.writeHead(503);
            res.end(JSON.stringify({ ok: false, error: 'NeuralHub not attached' }));
            return;
          }
          const env = createCommandEnvelope({
            ...body,
            epoch: body.epoch ?? this.neuralHub.epoch,
          });
          const result = this.neuralHub.dispatch(env);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, ...result }));
          return;
        }
        if (req.method === 'GET' && pathname.startsWith('/api/tts/') && pathname.endsWith('.mp3')) {
          const audioId = pathname.slice('/api/tts/'.length, -'.mp3'.length);
          const cached = this.stageSession.getCachedAudio(audioId);
          if (!cached) {
            if (req.method === 'GET' && !pathname.startsWith('/api/')) {
          const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
          const filePath = resolve(WEB_DIR, rel);
          if (filePath.startsWith(WEB_DIR + '/') && existsSync(filePath) && statSync(filePath).isFile()) {
            const mime = STATIC_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
            const stat = statSync(filePath);
            res.writeHead(200, { 'Content-Type': mime, 'Content-Length': String(stat.size) });
            createReadStream(filePath).pipe(res);
            return;
          }
        }
        res.writeHead(404);
            res.end(JSON.stringify({ ok: false, error: 'TTS audio not found or expired' }));
            return;
          }
          res.writeHead(200, {
            'Content-Type': cached.mimeType || 'audio/mpeg',
            'Content-Length': String(cached.buffer.length),
          });
          res.end(cached.buffer);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/stage/turn_start') {
          const body = await readJsonBody(req);
          const result = await this.stageSession.handleTurnStart(body);
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/stage/step_ack') {
          const body = await readJsonBody(req);
          const result = this.stageSession.handleStepAck(body);
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/stage/cancel') {
          const body = await readJsonBody(req);
          const result = this.stageSession.handleCancel(body);
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/stage/stream') {
          const body = await readJsonBody(req);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          const sendEvent = (event, payload) => {
            if (!res.writableEnded) {
              res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
            }
          };
          const onClose = () => {
            if (!res.writableEnded) {
              this.stageSession.handleCancel({ turn_id: body.turn_id, epoch: body.epoch });
            }
          };
          res.on('close', onClose);
          try {
            const result = await this.stageSession.handleTurnStart(body, {
              onStep: (step) => sendEvent('step', step),
            });
            sendEvent('turn_end', result.end);
          } finally {
            res.removeListener('close', onClose);
            if (!res.writableEnded) res.end();
          }
          return;
        }
        if (req.method === 'POST' && req.url === '/api/tts') {
          const body = await readJsonBody(req);
          const text = String(body.text ?? '').trim();
          if (!text) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: 'text is required' }));
            return;
          }
          const abortCtrl = new AbortController();
          const onClose = () => {
            if (!res.writableEnded) abortCtrl.abort();
          };
          res.on('close', onClose);
          try {
            if (!this.ttsAdapter) {
              const est = estimateSpeechDurationMs(text);
              res.writeHead(200);
              res.end(JSON.stringify({
                ok: false,
                fallback: true,
                provider: 'virtual',
                error: 'TTS adapter not configured',
                estimatedDurationMs: est,
                boundaries: createVirtualTimelineBoundaries(text, est),
              }));
              return;
            }
            const ttsResp = await this.ttsAdapter.synthesize({
              text,
              voice: body.voice ?? null,
              rate: body.rate ?? '+0%',
              pitch: body.pitch ?? '+0Hz',
              signal: abortCtrl.signal,
            });
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, fallback: false, ...ttsResp }));
          } catch (err) {
            if (abortCtrl.signal.aborted) return;
            const est = estimateSpeechDurationMs(text);
            res.writeHead(200);
            res.end(JSON.stringify({
              ok: false,
              fallback: true,
              provider: 'virtual',
              error: err?.message ?? String(err),
              estimatedDurationMs: est,
              boundaries: createVirtualTimelineBoundaries(text, est),
            }));
          } finally {
            res.removeListener('close', onClose);
          }
          return;
        }
        if (req.method === 'POST' && req.url === '/api/release') {
          const receipts = this.releaseNow();
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, receipts }));
          return;
        }
        if (req.method === 'POST' && pathname === '/api/message') {
          const body = await readJsonBody(req);
          const inputText = String(body.text ?? body.message ?? '');
          const scene = body.scene ?? body.sceneContext ?? null;
          const actorState = body.actor_state ?? body.actorState ?? null;
          if (body.planner === 'sglang' || body.actor_key) {
            const result = await this.#handleSGLangMessage(inputText, {
              actorKey: body.actor_key ?? null,
              scene,
              actorState,
            });
            res.writeHead(200);
            res.end(JSON.stringify(result));
            return;
          }
          const result = await this.handleMessage(inputText, {
            interrupt: Boolean(body.interrupt),
            planner: body.planner ?? null,
            connectLlm: body.connectLlm,
            scene,
            actorState,
          });
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'GET' && !pathname.startsWith('/api/')) {
          const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
          const filePath = resolve(WEB_DIR, rel);
          if (filePath.startsWith(WEB_DIR + '/') && existsSync(filePath) && statSync(filePath).isFile()) {
            const mime = STATIC_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
            const stat = statSync(filePath);
            res.writeHead(200, { 'Content-Type': mime, 'Content-Length': String(stat.size) });
            createReadStream(filePath).pipe(res);
            return;
          }
        }
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err?.message ?? 'Internal error' }));
      }
    });

    return new Promise((resolve) => {
      this.server.listen(port, host, () => resolve(this.server));
    });
  }

  close() {
    this.lifecycle.release();
    const closingDispatcher = this.dispatcher?.shutdown ? this.dispatcher.shutdown() : Promise.resolve();
    const closingNeedle = this.needleClient?.close ? this.needleClient.close() : Promise.resolve();
    const closingTTS = this.ttsAdapter?.close ? this.ttsAdapter.close() : Promise.resolve();
    if (!this.server) return Promise.all([closingDispatcher, closingNeedle, closingTTS]).then(() => undefined);
    return Promise.all([
      closingDispatcher,
      closingNeedle,
      closingTTS,
      new Promise((resolve) => this.server.close(() => resolve())),
    ]).then(() => undefined);
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}
