/**
 * 大脑服务（BrainService）— 与边缘设备主控彻底分离。
 *
 * 只负责：
 * - 语义理解与对话（Slot 0 / Slot 1 双槽隔离）
 * - 把自然语言翻译为标准 CommandEnvelope，通过传输回调发往边缘端（支持进程内或 HTTP/WS/BLE）
 * - 异步接收边缘端回推的 ReceiptEnvelope 与 StateSnapshot，更新自身记忆上下文
 *   （严格遵守 retry_allowed: false，不因回执触发死循环重发）
 *
 * 绝不直接操作边缘端的 MotionController、资源锁或硬件驱动。
 */

import { sanitizeDialoguePayload, sanitizeIntentPayload } from '../gateway/firewall.mjs';
import { formatProprioception } from '../semantic/proprioception.mjs';
import { resolveVRMResources } from '../protocol/body_adapter.mjs';
import { createCommandEnvelope } from '../protocol/envelopes.mjs';

export class BrainService {
  constructor({
    llmClient,
    sendToEdge = null,
    edgeUrl = null,
    getEdgeSnapshot = null,
    defaultTargetBody = 'vrm_main',
  } = {}) {
    this.llmClient = llmClient;
    this.edgeUrl = edgeUrl ? edgeUrl.replace(/\/$/, '') : null;
    this.sendToEdge = sendToEdge ?? (this.edgeUrl ? (env) => this.#postEdgeCommand(env) : null);
    this.getEdgeSnapshot = getEdgeSnapshot;
    this.defaultTargetBody = defaultTargetBody;
    this.history = [];
    this.slot0History = [];
    this.recentReceipts = [];
  }

  /** 接收边缘端异步推回的回执（不自动重试） */
  handleReceipt(receipt) {
    if (!receipt) return;
    this.recentReceipts.push(receipt);
    if (this.recentReceipts.length > 16) {
      this.recentReceipts.splice(0, this.recentReceipts.length - 16);
    }
  }

  /** 处理一条用户消息，经 Slot 0 规划后只通过信封与边缘端交互 */
  async processMessage(text, { interrupt = false } = {}) {
    const bodyContext = this.#bodyContext();
    const intentResp = await this.llmClient.planIntent(text, this.slot0History, bodyContext);
    const intentCheck = sanitizeIntentPayload(intentResp.result);
    if (!intentCheck.ok) {
      return { ok: false, error: intentCheck.reason };
    }
    const { operation, base, intents } = intentCheck.value;
    const baseOut = {
      ...base,
      state: base.rest ? 'idle' : base.intensity > 0.7 ? 'activity' : 'chat',
    };

    if (operation === 'release') {
      const env = createCommandEnvelope({
        priority: 'user_interrupt',
        source: 'cloud',
        target_body: this.defaultTargetBody,
        resources: ['body.whole'],
        operation: 'release',
        ttl_ms: 500,
        idempotent: true,
        payload: { action: 'release' },
      });
      const res = await this.#dispatch(env);
      this.#pushSlot0History(text, intentCheck.value);
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents: [],
        actions: [],
        receipts: res ? [res.receipt, ...(res.preemptedReceipts ?? [])] : [],
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
      };
    }

    if (operation === 'command') {
      const receipts = [];
      const acceptedActions = [];
      for (const act of intents) {
        const env = createCommandEnvelope({
          priority: interrupt ? 'user_interrupt' : 'normal',
          source: 'cloud',
          target_body: this.defaultTargetBody,
          resources: resolveVRMResources(act.side),
          operation: 'command',
          ttl_ms: Math.max(2000, Math.round((act.hold || 0) * 1000)),
          payload: { ...act, hold_ms: Math.round((act.hold || 0) * 1000) },
        });
        const res = await this.#dispatch(env);
        if (res?.receipt) {
          receipts.push(res.receipt, ...(res.preemptedReceipts ?? []));
          if (res.receipt.status === 'accepted') acceptedActions.push(act.actionKey);
        }
      }
      this.#pushSlot0History(text, intentCheck.value);
      this.#pushHistory('user', text);
      return {
        ok: true,
        operation,
        base: baseOut,
        intents,
        actions: acceptedActions,
        receipts,
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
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
        receipts: [],
        expression: 'neutral',
        gesture: 'none',
        engagement: 'short',
        slot0Source: intentResp.source,
        slot1Called: false,
        reply: '这个动作暂时还不在我的动作库里哦。',
      };
    }

    // chat 模式：仅此时调用 Slot 1
    const dlgResp = await this.llmClient.generateDialogue(text, this.history, bodyContext);
    const dlg = sanitizeDialoguePayload(dlgResp.result).value;
    const chatIntents = [];
    const receipts = [];

    if (dlg.gesture === 'left_wave' || dlg.gesture === 'right_wave') {
      const side = dlg.gesture === 'left_wave' ? 'left' : 'right';
      const waveIntent = {
        actionKey: `${side}-挥手`,
        part: 'arm',
        side,
        action: '挥手',
        height: 'mid',
        amplitude: 0.85,
        speed: 1.0,
        hold: 0,
        delay: 0,
      };
      chatIntents.push(waveIntent);
      const env = createCommandEnvelope({
        priority: 'normal',
        source: 'cloud',
        target_body: this.defaultTargetBody,
        resources: resolveVRMResources(side),
        operation: 'command',
        ttl_ms: 2000,
        payload: { ...waveIntent, hold_ms: 2000 },
      });
      const res = await this.#dispatch(env);
      if (res?.receipt) receipts.push(res.receipt, ...(res.preemptedReceipts ?? []));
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
      receipts,
      slot0Source: intentResp.source,
      slot1Called: true,
      slot1Source: dlgResp.source,
      ...dlg,
    };
  }

  async #dispatch(envelope) {
    if (!this.sendToEdge) return null;
    const res = await this.sendToEdge(envelope);
    if (res?.receipt) this.handleReceipt(res.receipt);
    return res;
  }

  async #postEdgeCommand(envelope) {
    const resp = await fetch(`${this.edgeUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });
    if (!resp.ok) throw new Error(`Edge HTTP ${resp.status}`);
    return resp.json();
  }

  #bodyContext() {
    if (!this.getEdgeSnapshot) return '';
    try {
      return formatProprioception(this.getEdgeSnapshot());
    } catch {
      return '';
    }
  }

  #pushHistory(role, content) {
    this.history.push({ role, content });
    if (this.history.length > 16) this.history = this.history.slice(-16);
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
}
