/**
 * 边缘设备主控运行时（EdgeRuntime）— 零 LLM 依赖、断网可自治。
 *
 * 严格对应流程图闭环：
 *   A(获取自身状态) -> B(等待输入) --异步--> C((云端连接))
 *   D((本地输入)) / E((云端输入)) -> F(结构化输入 CommandEnvelope)
 *   -> G{判断输入优先级与自身状态}
 *      |-- no  --> H(返回 ReceiptEnvelope + 异步通知云端)
 *      |-- yes --> I(状态更新与加锁)
 *                  -> J(异步执行，带 AbortSignal + Watchdog 超时)
 *                     |-- 异常/超时 --> K(异常状态更新 + 释放锁 + 异步回执)
 *                     |-- 执行完成  --> L(完成状态更新 + 释放锁 + 异步回执)
 */

import { createCommandEnvelope, createReceiptEnvelope } from '../protocol/envelopes.mjs';
import { NeuralHub } from '../protocol/hub.mjs';

export class EdgeRuntime {
  constructor({
    hub = null,
    defaultExecTimeoutMs = 5000,
    onReceipt = null,
    cloudConnector = null,
  } = {}) {
    this.hub = hub ?? new NeuralHub();
    this.defaultExecTimeoutMs = defaultExecTimeoutMs;
    this.cloudConnector = cloudConnector;
    this.cloudState = 'disconnected'; // disconnected | connecting | connected | error
    this.lastCloudError = null;

    // 活跃异步执行句柄: cmd_id -> { controller, timer, targetBody, canceled }
    this.runningTasks = new Map();
    this.receiptListeners = new Set();
    if (typeof onReceipt === 'function') {
      this.receiptListeners.add(onReceipt);
    }
  }

  /** 注册身体适配器（VRM、虚拟灯、机器人等） */
  registerBody(adapter) {
    return this.hub.registerBody(adapter);
  }

  /** A: 获取自身状态（低频语义快照） */
  getOwnState(nowMs = Date.now()) {
    return this.hub.snapshot(nowMs);
  }

  /** 注册回执/状态回推监听器（例如云端连接 C 或本地 UI） */
  onReceipt(listener) {
    this.receiptListeners.add(listener);
    return () => this.receiptListeners.delete(listener);
  }

  /**
   * B -> C: 异步发起云端连接（永不阻塞本地输入）。
   * 即使云端离线或报错，边缘端本地输入 D 依然正常工作。
   */
  connectCloudAsync() {
    if (!this.cloudConnector) {
      this.cloudState = 'disconnected';
      return Promise.resolve({ ok: false, state: this.cloudState, reason: 'no cloudConnector configured' });
    }
    this.cloudState = 'connecting';
    this.lastCloudError = null;
    return Promise.resolve()
      .then(() => this.cloudConnector({ runtime: this, submitCloud: (raw) => this.submitCloud(raw) }))
      .then(() => {
        this.cloudState = 'connected';
        return { ok: true, state: this.cloudState };
      })
      .catch((err) => {
        this.cloudState = 'error';
        this.lastCloudError = err?.message ?? String(err);
        return { ok: false, state: this.cloudState, error: this.lastCloudError };
      });
  }

  /** D -> F: 本地输入入口（按键 / 语音 / 急停 / Needle 3 反射弧） */
  submitLocal(rawInput, { asyncExecute = null, timeoutMs = null, nowMs = Date.now() } = {}) {
    const envelope = this.structureInput(rawInput, 'local');
    return this.#processEnvelope(envelope, { asyncExecute, timeoutMs, nowMs });
  }

  /** E -> F: 云端输入入口（云端或本地独立大模型） */
  submitCloud(rawInput, { asyncExecute = null, timeoutMs = null, nowMs = Date.now() } = {}) {
    const envelope = this.structureInput(rawInput, 'cloud');
    return this.#processEnvelope(envelope, { asyncExecute, timeoutMs, nowMs });
  }

  /** F: 结构化输入 — 将任意来源的输入归一为 CommandEnvelope */
  structureInput(rawInput, source = 'local') {
    const raw = rawInput && typeof rawInput === 'object' ? rawInput : {};
    const epoch = raw.epoch ?? this.hub.epoch;
    return createCommandEnvelope({
      ...raw,
      source: raw.source ?? source,
      epoch,
    });
  }

  /**
   * G -> H / I -> J -> K / L 核心主控流程。
   * 返回 { receipt, preemptedReceipts, taskPromise? }
   */
  #processEnvelope(envelope, { asyncExecute = null, timeoutMs = null, nowMs = Date.now() } = {}) {
    // G: 判断输入优先级、资源锁与自身状态（NeuralHub 统一仲裁）
    const { receipt, preemptedReceipts, deduplicated } = this.hub.dispatch(envelope, nowMs);

    // 若发生抢占，取消旧执行句柄（AbortSignal），防止旧 J 覆盖新状态
    for (const pr of preemptedReceipts) {
      this.#cancelRunningTask(pr.cmd_id);
      this.#emitReceiptAsync(pr);
    }

    // H: 被拒绝/幂等去重/瞬时已完成 -> 直接异步回传回执
    if (receipt.status !== 'accepted' || deduplicated) {
      this.#emitReceiptAsync(receipt);
      return { receipt, preemptedReceipts, deduplicated: Boolean(deduplicated), taskPromise: null };
    }

    // 若无异步执行体（例如瞬时同步动作 / release），无需挂起 J
    if (typeof asyncExecute !== 'function') {
      this.#emitReceiptAsync(receipt);
      return { receipt, preemptedReceipts, deduplicated: false, taskPromise: null };
    }

    // I -> J: 标记执行中并启动带 AbortSignal + Watchdog 超时的异步执行
    const controller = new AbortController();
    const effectiveTimeout = timeoutMs ?? envelope.ttl_ms ?? this.defaultExecTimeoutMs;
    const task = {
      cmd_id: envelope.cmd_id,
      target_body: envelope.target_body,
      controller,
      timer: null,
      canceled: false,
    };
    this.runningTasks.set(envelope.cmd_id, task);

    this.hub.stateStore.upsertBodyState(
      envelope.target_body,
      { executing_cmd_id: envelope.cmd_id, execution_status: 'running' },
      nowMs,
    );
    this.#emitReceiptAsync(receipt);

    const taskPromise = new Promise((resolve) => {
      let settled = false;
      const finish = (finalStatus, reason, statePatch = null) => {
        if (settled) return;
        settled = true;
        if (task.timer) {
          clearTimeout(task.timer);
          task.timer = null;
        }
        // 若已被更高优先级指令抢占取消，严禁覆盖新任务的状态或释放新锁
        if (task.canceled || this.runningTasks.get(envelope.cmd_id) !== task) {
          resolve({ ignored: true, reason: 'task preempted or superseded' });
          return;
        }
        this.runningTasks.delete(envelope.cmd_id);
        this.hub.lockManager.releaseByCmd(envelope.cmd_id);

        // K (异常/超时) 或 L (执行完成)：状态更新与异步回执
        const patch = {
          executing_cmd_id: null,
          execution_status: finalStatus === 'completed' ? 'idle' : 'error',
          ...(statePatch ?? {}),
        };
        const nextVer = this.hub.stateStore.upsertBodyState(envelope.target_body, patch);
        const finalReceipt = createReceiptEnvelope({
          cmd_id: envelope.cmd_id,
          target_body: envelope.target_body,
          status: finalStatus,
          state_version: nextVer,
          retry_allowed: false,
          reason,
        });
        this.hub.stateStore.recordReceipt(finalReceipt);
        this.#emitReceiptAsync(finalReceipt);
        resolve(finalReceipt);
      };

      // Watchdog 超时保护 -> K
      task.timer = setTimeout(() => {
        controller.abort();
        finish('timeout', `execution exceeded ${effectiveTimeout}ms`);
      }, Math.max(20, effectiveTimeout));
      task.timer.unref?.();

      Promise.resolve()
        .then(() => asyncExecute({ envelope, signal: controller.signal }))
        .then((res) => {
          finish('completed', res?.reason ?? 'completed', res?.statePatch ?? null);
        })
        .catch((err) => {
          if (task.canceled) {
            resolve({ ignored: true, reason: 'aborted by preemption' });
            return;
          }
          finish('safety_blocked', err?.message ?? 'execution error');
        });
    });

    return { receipt, preemptedReceipts, deduplicated: false, taskPromise };
  }

  #cancelRunningTask(cmdId) {
    const task = this.runningTasks.get(cmdId);
    if (!task) return;
    task.canceled = true;
    if (task.timer) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    this.runningTasks.delete(cmdId);
    task.controller.abort();
  }

  /** 异步推送回执（不阻塞主控仲裁路径） */
  #emitReceiptAsync(receipt) {
    if (this.receiptListeners.size === 0) return;
    queueMicrotask(() => {
      for (const listener of this.receiptListeners) {
        try {
          listener(receipt, this.getOwnState());
        } catch {
          // 回执推送失败不能影响边缘主控稳定性
        }
      }
    });
  }

  /** 优雅关闭：清理所有在途计时器与异步句柄 */
  shutdown() {
    for (const cmdId of [...this.runningTasks.keys()]) {
      this.#cancelRunningTask(cmdId);
    }
  }
}
