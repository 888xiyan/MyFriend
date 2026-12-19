/**
 * 记忆/状态层（本体感觉）：低频语义 StateSnapshot 存储与 CAS 版本校验。
 *
 * 只保存离散语义状态、活跃锁摘要与近期回执，不保存 20Hz 高频关节流，
 * 避免大模型被高频噪声淹没，并确保大小脑之间共享一致的“当前在干嘛”。
 */

export class StateStore {
  constructor({ maxReceipts = 16, maxEvents = 64 } = {}) {
    this.version = 1;
    this.updatedAtMs = Date.now();
    this.maxReceipts = maxReceipts;
    this.maxEvents = maxEvents;
    this.bodies = new Map();
    this.recentReceipts = [];
    this.events = [];
  }

  /** 更新或初始化某身体的语义状态并递增 state_version */
  upsertBodyState(bodyId, patch = {}, nowMs = Date.now()) {
    const prev = this.bodies.get(bodyId) ?? { online: true };
    const next = { ...prev, ...patch };
    this.bodies.set(bodyId, next);
    this.version += 1;
    this.updatedAtMs = nowMs;
    this.recordEvent({ type: 'body_state', body_id: bodyId, state_version: this.version, patch }, nowMs);
    return this.version;
  }

  /** 记录一条回执并递增版本（供大模型下一轮感知“刚刚发生了什么”） */
  recordReceipt(receipt, nowMs = Date.now()) {
    this.recentReceipts.push({
      cmd_id: receipt.cmd_id,
      target_body: receipt.target_body,
      status: receipt.status,
      remaining_ms: receipt.remaining_ms,
      reason: receipt.reason,
      at_ms: nowMs,
    });
    if (this.recentReceipts.length > this.maxReceipts) {
      this.recentReceipts.splice(0, this.recentReceipts.length - this.maxReceipts);
    }
    this.version += 1;
    this.updatedAtMs = nowMs;
    return this.version;
  }

  recordEvent(event, nowMs = Date.now()) {
    this.events.push({ ...event, at_ms: nowMs });
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
  }

  /** CAS 校验：若调用方指定 expected_state_version，则必须等于当前版本 */
  checkVersion(expectedVersion) {
    if (expectedVersion === null || expectedVersion === undefined) return true;
    return Number(expectedVersion) === this.version;
  }

  /** 生成可同步给大模型 / API 的低频语义快照 */
  snapshot(lockManager = null, nowMs = Date.now()) {
    const bodiesObj = {};
    for (const [bodyId, state] of this.bodies.entries()) {
      bodiesObj[bodyId] = {
        ...state,
        active_locks: lockManager ? lockManager.getActiveLocks(bodyId, nowMs) : [],
      };
    }
    return {
      state_version: this.version,
      updated_at_ms: this.updatedAtMs,
      bodies: bodiesObj,
      recent_receipts: [...this.recentReceipts],
    };
  }
}
