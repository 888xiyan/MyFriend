/**
 * 神经中枢（NeuralHub）：整合 CapabilityManifest 注册、cmd_id 幂等去重、
 * CAS state_version 校验、层级资源锁仲裁与结构化 ReceiptEnvelope 回执总线。
 */

import {
  createReceiptEnvelope,
  validateCommandEnvelope,
} from './envelopes.mjs';
import { validateCapabilityManifest } from './body_adapter.mjs';
import { ResourceLockManager } from './lock_manager.mjs';
import { StateStore } from './state_store.mjs';

export class NeuralHub {
  constructor({ lockManager = null, stateStore = null } = {}) {
    this.lockManager = lockManager ?? new ResourceLockManager();
    this.stateStore = stateStore ?? new StateStore();
    this.bodies = new Map(); // body_id -> BodyAdapter
    this.epoch = 0;
  }

  /** 注册一个新身体及其能力清单 */
  registerBody(adapter) {
    validateCapabilityManifest(adapter?.manifest);
    const id = adapter.manifest.body_id;
    this.bodies.set(id, adapter);
    this.lockManager.registerHierarchy(id, adapter.manifest.resources);
    if (typeof adapter.getSemanticState === 'function') {
      this.stateStore.upsertBodyState(id, adapter.getSemanticState());
    }
    return id;
  }

  listManifests() {
    return [...this.bodies.values()].map((b) => b.manifest);
  }

  nextEpoch() {
    this.epoch += 1;
    return this.epoch;
  }

  /** 清理过期租约并同步状态 */
  sweep(nowMs = Date.now()) {
    const expired = this.lockManager.sweepExpired(nowMs);
    for (const item of expired) {
      this.stateStore.recordEvent({ type: 'lease_expired', ...item }, nowMs);
    }
    return expired;
  }

  /**
   * 核心仲裁入口：接收 CommandEnvelope，返回 { receipt, preemptedReceipts }。
   * 绝不静默丢弃指令。
   */
  dispatch(envelope, nowMs = Date.now()) {
    const check = validateCommandEnvelope(envelope);
    if (!check.ok) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope?.cmd_id ?? 'unknown',
        target_body: envelope?.target_body ?? 'unknown',
        status: 'unsupported',
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: check.reason,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    // 1. cmd_id 幂等去重（应对弱网/BLE 重传）
    const cached = this.lockManager.getCachedReceipt(envelope.cmd_id, nowMs);
    if (cached) {
      return { receipt: cached, preemptedReceipts: [], deduplicated: true };
    }

    // 2. 目标身体存在性与能力校验
    const body = this.bodies.get(envelope.target_body);
    if (!body) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope.cmd_id,
        target_body: envelope.target_body,
        status: 'unsupported',
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `body not registered: ${envelope.target_body}`,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    const actionName = envelope.operation === 'release' ? 'release' : envelope.payload?.action;
    if (actionName && typeof body.supportsAction === 'function' && !body.supportsAction(actionName)) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope.cmd_id,
        target_body: envelope.target_body,
        status: 'unsupported',
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `body ${envelope.target_body} does not support action: ${actionName}`,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    // 3. CAS 陈旧状态校验
    if (!this.stateStore.checkVersion(envelope.expected_state_version)) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope.cmd_id,
        target_body: envelope.target_body,
        status: 'stale_state',
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `expected state_version ${envelope.expected_state_version}, actual ${this.stateStore.version}`,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    // 4. 急停/打断推进 epoch
    let effectiveEpoch = envelope.epoch;
    if (envelope.priority === 'emergency' || envelope.priority === 'user_interrupt') {
      effectiveEpoch = Math.max(envelope.epoch, this.nextEpoch());
    } else if (effectiveEpoch < this.epoch) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope.cmd_id,
        target_body: envelope.target_body,
        status: 'preempted',
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `stale epoch ${effectiveEpoch} < ${this.epoch}`,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    // 5. 层级资源锁仲裁
    const leaseMs =
      envelope.operation === 'release'
        ? 100
        : Math.max(envelope.ttl_ms ?? 3000, envelope.payload?.hold_ms ?? 0);

    const lockResult = this.lockManager.acquire({
      target_body: envelope.target_body,
      cmd_id: envelope.cmd_id,
      epoch: effectiveEpoch,
      priority: envelope.priority,
      resources: envelope.resources,
      lease_ms: leaseMs,
      nowMs,
    });

    if (!lockResult.granted) {
      const receipt = createReceiptEnvelope({
        cmd_id: envelope.cmd_id,
        target_body: envelope.target_body,
        status: 'busy',
        holder_cmd_id: lockResult.holder_cmd_id,
        locked_resources: lockResult.lockedResources,
        remaining_ms: lockResult.remaining_ms,
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `resource busy by ${lockResult.holder_cmd_id}`,
      });
      this.stateStore.recordReceipt(receipt, nowMs);
      this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);
      return { receipt, preemptedReceipts: [] };
    }

    // 为被抢占的旧指令生成 preempted 回执
    const preemptedReceipts = lockResult.preemptedCmdIds.map((oldCmdId) => {
      const pr = createReceiptEnvelope({
        cmd_id: oldCmdId,
        target_body: envelope.target_body,
        status: 'preempted',
        holder_cmd_id: envelope.cmd_id,
        state_version: this.stateStore.version,
        retry_allowed: false,
        reason: `preempted by ${envelope.cmd_id} (${envelope.priority})`,
      });
      this.stateStore.recordReceipt(pr, nowMs);
      return pr;
    });

    // 6. 执行身体适配器
    const execResult = body.execute(envelope);
    if (execResult.statePatch) {
      this.stateStore.upsertBodyState(envelope.target_body, execResult.statePatch, nowMs);
    }

    // 瞬时/幂等/不支持/release 指令执行完立即释放锁
    const immediateStatuses = new Set(['already_on', 'already_off', 'unsupported', 'completed', 'safety_blocked']);
    if (
      immediateStatuses.has(execResult.status) ||
      execResult.releaseImmediately ||
      envelope.idempotent ||
      envelope.operation === 'release'
    ) {
      this.lockManager.releaseByCmd(envelope.cmd_id);
    }

    const receipt = createReceiptEnvelope({
      cmd_id: envelope.cmd_id,
      target_body: envelope.target_body,
      status: execResult.status,
      locked_resources: envelope.operation === 'release' ? [] : lockResult.lockedResources,
      remaining_ms: execResult.status === 'accepted' && envelope.operation !== 'release' ? leaseMs : 0,
      state_version: this.stateStore.version,
      retry_allowed: false,
      reason: execResult.reason ?? '',
    });
    this.stateStore.recordReceipt(receipt, nowMs);
    this.lockManager.cacheReceipt(envelope.cmd_id, receipt, nowMs);

    return { receipt, preemptedReceipts };
  }

  /** 获取当前完整低频语义快照 */
  snapshot(nowMs = Date.now()) {
    this.sweep(nowMs);
    return this.stateStore.snapshot(this.lockManager, nowMs);
  }
}
