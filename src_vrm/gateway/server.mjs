/**
 * 第 2 层：网关与编排层 — 本地 HTTP 网关与请求编排。
 *
 * 接口：
 * - GET  /api/health   健康检查与生命周期状态
 * - GET  /api/state    当前姿态摘要与遥测滑窗
 * - POST /api/message  统一入口：默认先走 Needle；空调用且允许时再升级本地模型
 * - POST /api/release  中断当前动作并返回待机底座
 */

import { createServer } from 'node:http';
import { createCommandEnvelope } from '../protocol/envelopes.mjs';
import { resolveVRMResources } from '../protocol/body_adapter.mjs';
import { compileNeedleCalls } from '../semantic/needle_compile.mjs';
import { formatProprioception } from '../semantic/proprioception.mjs';
import { createVirtualTimelineBoundaries, estimateSpeechDurationMs } from '../tts/edge_tts_adapter.mjs';
import { sanitizeDialoguePayload, sanitizeIntentPayload } from './firewall.mjs';
import { CommandQueue } from './queue.mjs';
import { LLMProcessLifecycle } from './lifecycle.mjs';

export class AvatarGateway {
  constructor({ llmClient, motionController, telemetry, neuralHub = null, needleClient = null, ttsAdapter = null, idleReleaseMs = 5 * 60 * 1000, weightsMode = 'fallback', assetMode = 'fallback' } = {}) {
    this.llmClient = llmClient;
    this.motionController = motionController;
    this.telemetry = telemetry;
    this.neuralHub = neuralHub;
    this.needleClient = needleClient;
    this.ttsAdapter = ttsAdapter;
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

  #defaultPlanner() {
    return this.needleClient?.ready ? 'needle' : 'llm';
  }

  /**
   * 核心消息编排：
   * - planner=needle：先走反射弧；空调用且 connectLlm 时升级本地模型
   * - planner=llm：保持原来的 Slot 0 / Slot 1 链路
   */
  async handleMessage(text, { interrupt = false, planner = null, connectLlm = true } = {}) {
    const mode = planner === 'llm' || planner === 'needle' ? planner : this.#defaultPlanner();
    if (mode === 'needle') {
      return this.#handleNeedleMessage(text, { interrupt, connectLlm: connectLlm !== false });
    }
    return this.#handleLlmMessage(text, { interrupt });
  }

  async #handleNeedleMessage(text, { interrupt = false, connectLlm = true } = {}) {
    const myEpoch = interrupt ? this.queue.interrupt() : this.queue.epoch;
    if (!this.needleClient?.ready) {
      if (connectLlm) return this.#handleLlmMessage(text, { interrupt: false, epoch: myEpoch });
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
      if (connectLlm) return this.#handleLlmMessage(text, { interrupt: false, epoch: myEpoch });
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
        const llmResult = await this.#handleLlmMessage(text, { interrupt, epoch: myEpoch });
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
  async #handleLlmMessage(text, { interrupt = false, epoch = null } = {}) {
    await this.#ensureLlmReady();
    const myEpoch = epoch ?? (interrupt ? this.queue.interrupt() : this.queue.epoch);

    const intentResp = await this.llmClient.planIntent(text, this.slot0History, this.#bodyContext());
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
    const dlgResp = await this.llmClient.generateDialogue(text, this.history, this.#bodyContext());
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

  #bodyContext() {
    if (!this.neuralHub) return '';
    return formatProprioception(this.neuralHub.snapshot());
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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      try {
        if (req.method === 'GET' && req.url === '/api/health') {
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
        if (req.method === 'GET' && req.url === '/api/state') {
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
        if (req.method === 'POST' && req.url === '/api/message') {
          const body = await readJsonBody(req);
          const inputText = String(body.text ?? body.message ?? '');
          const result = await this.handleMessage(inputText, {
            interrupt: Boolean(body.interrupt),
            planner: body.planner ?? null,
            connectLlm: body.connectLlm,
          });
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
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
    const closingNeedle = this.needleClient?.close ? this.needleClient.close() : Promise.resolve();
    const closingTTS = this.ttsAdapter?.close ? this.ttsAdapter.close() : Promise.resolve();
    if (!this.server) return Promise.all([closingNeedle, closingTTS]).then(() => undefined);
    return Promise.all([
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
