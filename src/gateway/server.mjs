/**
 * 第 2 层：网关与编排层 — 本地 HTTP 网关与请求编排。
 *
 * 接口：
 * - GET  /api/health   健康检查与生命周期状态
 * - GET  /api/state    当前姿态摘要与遥测滑窗
 * - POST /api/message  统一入口：每条消息必经 Slot 0；仅 chat 模式才触发 Slot 1
 * - POST /api/release  中断当前动作并返回待机底座
 */

import { createServer } from 'node:http';
import { sanitizeDialoguePayload, sanitizeIntentPayload } from './firewall.mjs';
import { CommandQueue } from './queue.mjs';
import { LLMProcessLifecycle } from './lifecycle.mjs';

export class AvatarGateway {
  constructor({ llmClient, motionController, telemetry }) {
    this.llmClient = llmClient;
    this.motionController = motionController;
    this.telemetry = telemetry;
    this.lifecycle = new LLMProcessLifecycle();
    this.queue = new CommandQueue({ maxDepth: 8 });
    this.history = [];
    this.server = null;
  }

  /** 核心消息编排流程：Slot 0 必经，指令模式绝不调 Slot 1 */
  async handleMessage(text, { interrupt = false } = {}) {
    await this.lifecycle.ensureReady();
    const myEpoch = interrupt ? this.queue.interrupt() : this.queue.epoch;

    const intentResp = await this.llmClient.planIntent(text, this.history);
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
      this.motionController.releaseAction();
      this.motionController.isSpeaking = false;
      this.motionController.setExpression('neutral');
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents: [],
        actions: [],
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        queuedActions: 0,
      };
    }

    if (operation === 'command') {
      // 指令模式：严格不调用 Slot 1
      this.motionController.isSpeaking = false;
      for (const act of intents) {
        this.queue.enqueue(act);
        this.motionController.triggerAction({ actionKey: act.actionKey, intent: act });
      }
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents,
        expression: this.motionController.currentExpression,
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        actions: intents.map((a) => a.actionKey),
      };
    }

    if (operation === 'unsupported') {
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
    const dlgResp = await this.llmClient.generateDialogue(text, this.history);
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
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, llmState: this.lifecycle.state }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/state') {
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            expression: this.motionController.currentExpression,
            queueDepth: this.queue.size,
            telemetry: this.telemetry.snapshot(),
          }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/release') {
          this.queue.interrupt();
          this.motionController.releaseAction();
          this.motionController.setExpression('neutral');
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/message') {
          const body = await readJsonBody(req);
          const inputText = String(body.text ?? body.message ?? '');
          const result = await this.handleMessage(inputText, {
            interrupt: Boolean(body.interrupt),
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
    if (!this.server) return Promise.resolve();
    return new Promise((resolve) => this.server.close(() => resolve()));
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
