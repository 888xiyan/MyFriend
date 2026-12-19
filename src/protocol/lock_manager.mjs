/**
 * 神经中枢：层级资源锁管理器（支持包含关系、并行白名单、优先级抢占、Lease 超时回收与 cmd_id 幂等去重）。
 */

import { PRIORITY_RANK } from './envelopes.mjs';

export class ResourceLockManager {
  constructor({ dedupWindowMs = 60_000, defaultGraceMs = 300 } = {}) {
    this.dedupWindowMs = dedupWindowMs;
    this.defaultGraceMs = defaultGraceMs;
    // resource -> { cmd_id, epoch, priority, target_body, expiresAt, ownedSet }
    this.locks = new Map();
    // target_body -> resource hierarchy spec from CapabilityManifest
    this.hierarchies = new Map();
    // cmd_id -> { receipt, at }
    this.recentCmds = new Map();
  }

  /** 注册某身体的资源层级定义 */
  registerHierarchy(targetBody, resourcesSpec = {}) {
    this.hierarchies.set(targetBody, resourcesSpec);
  }

  /** 展开目标资源及其包含的子资源（例如 body.whole -> body.arms, body.arms.left, ...） */
  expandResources(targetBody, requested = []) {
    const spec = this.hierarchies.get(targetBody) ?? {};
    const result = new Set();
    const visit = (res) => {
      if (result.has(res)) return;
      result.add(res);
      const children = spec[res]?.contains;
      if (Array.isArray(children)) {
        for (const ch of children) visit(ch);
      }
    };
    for (const r of requested) visit(r);
    return [...result];
  }

  /** 判断两个资源是否允许并行（在任一方 parallel_with 中声明） */
  #areParallel(targetBody, a, b) {
    const spec = this.hierarchies.get(targetBody) ?? {};
    const pa = spec[a]?.parallel_with;
    const pb = spec[b]?.parallel_with;
    return (Array.isArray(pa) && pa.includes(b)) || (Array.isArray(pb) && pb.includes(a));
  }

  /** 生成全局锁键，避免不同身体的同名资源互相阻塞 */
  #lockKey(targetBody, resource) {
    return `${targetBody}::${resource}`;
  }

  /** 清理过期租约（Watchdog 防死锁）与过期的幂等缓存 */
  sweepExpired(nowMs = Date.now()) {
    const expired = [];
    for (const [key, entry] of this.locks.entries()) {
      if (nowMs >= entry.expiresAt) {
        this.locks.delete(key);
        expired.push({ key, target_body: entry.target_body, cmd_id: entry.cmd_id, resource: entry.resource });
      }
    }
    for (const [cmdId, rec] of this.recentCmds.entries()) {
      if (nowMs - rec.at > this.dedupWindowMs) {
        this.recentCmds.delete(cmdId);
      }
    }
    return expired;
  }

  /** 查询某 cmd_id 是否在幂等去重窗口内 */
  getCachedReceipt(cmdId, nowMs = Date.now()) {
    this.sweepExpired(nowMs);
    const rec = this.recentCmds.get(cmdId);
    return rec ? rec.receipt : null;
  }

  /** 缓存已处理的回执（用于弱网/BLE 重传去重） */
  cacheReceipt(cmdId, receipt, nowMs = Date.now()) {
    this.recentCmds.set(cmdId, { receipt, at: nowMs });
  }

  /**
   * 尝试获取一组资源锁。
   * 返回：
   * - { granted: true, preemptedCmdIds: string[], lockedResources: string[], expiresAt }
   * - { granted: false, holder_cmd_id, remaining_ms, lockedResources: string[] }
   */
  acquire({
    target_body,
    cmd_id,
    epoch = 0,
    priority = 'normal',
    resources = [],
    lease_ms = 3000,
    nowMs = Date.now(),
  }) {
    this.sweepExpired(nowMs);
    const expanded = this.expandResources(target_body, resources);
    const newRank = PRIORITY_RANK[priority] ?? 1;

    const conflicts = new Map(); // holder_cmd_id -> { entry, resource }
    for (const res of expanded) {
      const key = this.#lockKey(target_body, res);
      const holder = this.locks.get(key);
      if (!holder || holder.cmd_id === cmd_id) continue;
      if (this.#areParallel(target_body, res, holder.resource)) continue;
      conflicts.set(key, holder);
    }

    // 检查是否存在不可抢占的冲突持有者
    let blocking = null;
    for (const holder of conflicts.values()) {
      const holderRank = PRIORITY_RANK[holder.priority] ?? 1;
      const canPreempt =
        newRank > holderRank ||
        (priority === 'emergency') ||
        (newRank === holderRank && epoch > holder.epoch);
      if (!canPreempt) {
        if (!blocking || holder.expiresAt > blocking.expiresAt) {
          blocking = holder;
        }
      }
    }

    if (blocking) {
      return {
        granted: false,
        holder_cmd_id: blocking.cmd_id,
        remaining_ms: Math.max(0, blocking.expiresAt - nowMs),
        lockedResources: [...new Set([...conflicts.values()].map((h) => h.resource))],
      };
    }

    // 抢占冲突锁
    const preemptedCmdIds = new Set();
    for (const holder of conflicts.values()) {
      preemptedCmdIds.add(holder.cmd_id);
      this.releaseByCmd(holder.cmd_id);
    }

    const expiresAt = nowMs + Math.max(50, lease_ms) + this.defaultGraceMs;
    for (const res of expanded) {
      const key = this.#lockKey(target_body, res);
      this.locks.set(key, {
        cmd_id,
        epoch,
        priority,
        target_body,
        resource: res,
        expiresAt,
      });
    }

    return {
      granted: true,
      preemptedCmdIds: [...preemptedCmdIds],
      lockedResources: expanded,
      expiresAt,
    };
  }

  /** 释放指定 cmd_id 持有的全部锁 */
  releaseByCmd(cmdId) {
    let released = 0;
    for (const [key, entry] of this.locks.entries()) {
      if (entry.cmd_id === cmdId) {
        this.locks.delete(key);
        released += 1;
      }
    }
    return released;
  }

  /** 释放某身体的全部锁 */
  releaseBody(targetBody) {
    const preemptedCmdIds = new Set();
    for (const [key, entry] of this.locks.entries()) {
      if (entry.target_body === targetBody) {
        preemptedCmdIds.add(entry.cmd_id);
        this.locks.delete(key);
      }
    }
    return [...preemptedCmdIds];
  }

  /** 获取某身体当前活跃锁摘要（供 StateSnapshot 使用） */
  getActiveLocks(targetBody, nowMs = Date.now()) {
    this.sweepExpired(nowMs);
    const out = [];
    for (const entry of this.locks.values()) {
      if (entry.target_body !== targetBody) continue;
      out.push({
        resource: entry.resource,
        cmd_id: entry.cmd_id,
        priority: entry.priority,
        remaining_ms: Math.max(0, Math.round(entry.expiresAt - nowMs)),
      });
    }
    return out;
  }
}
