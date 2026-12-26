/**
 * Agency 双通道任务派发器（JobDispatcher）。
 *
 * 严格区分双执行通道：
 * 1. internal_preview（内部详情预览）：
 *    - 运行于主进程，默认占用 1 个并发名额 + 演员工位锁；
 *    - 生命周期由主进程负责（关闭/断连/心跳超时即释放）。
 * 2. external_worker（外部程序调用）：
 *    - 主进程完成 Preflight + 路由 + 资源分配后，spawn 独立子进程并移交句柄；
 *    - 严禁向子进程注入任何项目内部提示词（参数、环境变量、IPC 均禁止）；
 *    - 三重回收兜底：① 外部主动销毁 ② 主进程定期存活探活 ③ 子进程内部超时自毁。
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = resolve(HERE, 'worker_host.mjs');

/** 构造严格净化的 Worker 环境变量（严禁泄露任何内部提示词或密钥） */
function buildSanitizedWorkerEnv({
  jobId,
  actorKey,
  actorDir,
  sessionToken,
  autoDestroyMs,
}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    WORKER_JOB_ID: jobId,
    WORKER_ACTOR_KEY: actorKey,
    WORKER_ACTOR_DIR: actorDir,
    WORKER_SESSION_TOKEN: sessionToken,
    WORKER_AUTO_DESTROY_MS: String(autoDestroyMs),
    WORKER_HOST: '127.0.0.1',
    WORKER_PORT: '0',
  };
}

export class JobDispatcher {
  constructor({
    actorRegistry,
    poolManager,
    router,
    workerScript = WORKER_SCRIPT,
    defaultAutoDestroyMs = 60_000,
    heartbeatIntervalMs = 5_000,
  } = {}) {
    this.actorRegistry = actorRegistry;
    this.poolManager = poolManager;
    this.router = router;
    this.workerScript = workerScript;
    this.defaultAutoDestroyMs = defaultAutoDestroyMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.jobSeq = 0;
    this.jobs = new Map(); // job_id -> record
    this.sweepTimer = null;
  }

  startHeartbeatLoop() {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.sweep().catch(() => {});
    }, this.heartbeatIntervalMs);
    this.sweepTimer.unref?.();
  }

  stopHeartbeatLoop() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  #nextJobId() {
    this.jobSeq += 1;
    return `job_${Date.now()}_${String(this.jobSeq).padStart(4, '0')}`;
  }

  #formatJob(rec) {
    return {
      job_id: rec.job_id,
      actor_key: rec.actor_key,
      owner_type: rec.owner_type,
      state: rec.state,
      selected_pools: rec.selected_pools,
      matched_rule_id: rec.matched_rule_id,
      worker_pid: rec.worker_pid,
      worker_endpoint: rec.worker_endpoint,
      auto_destroy_ms: rec.auto_destroy_ms,
      created_at_ms: rec.created_at_ms,
      last_heartbeat_ms: rec.last_heartbeat_ms,
      exit_reason: rec.exit_reason,
    };
  }

  listJobs() {
    return [...this.jobs.values()].map((r) => this.#formatJob(r));
  }

  getJob(jobId) {
    const rec = this.jobs.get(jobId);
    return rec ? this.#formatJob(rec) : null;
  }

  /** 创建任务（internal_preview 或 external_worker） */
  async createJob(request = {}) {
    const ownerType = request.owner_type === 'external_worker' ? 'external_worker' : 'internal_preview';
    const actorRef = request.actor_key ?? request.actor_id ?? 'default@1.0.0';
    const entry = this.actorRegistry?.resolve(actorRef, request.version ?? null);
    if (!entry) {
      return { ok: false, status: 404, error: `actor not found: ${actorRef}` };
    }
    if (entry.health === 'invalid') {
      return { ok: false, status: 422, error: `actor invalid: ${entry.key}`, checks: entry.checks };
    }

    // 路由匹配与资源池预占
    const route = this.router.explain({
      actor_id: entry.actor_id,
      version: entry.version,
      operation: request.operation ?? 'chat',
      complexity: request.complexity,
      tags: request.tags,
      required_tags: request.required_tags,
    });

    const leases = [];
    const selectedPools = {};
    const targetPool = request.pool ?? 'encoder';
    const targetInstance = route.selected?.[targetPool];
    if (targetInstance) {
      const acq = await this.poolManager.acquire(targetPool, targetInstance, { wait: false });
      if (!acq.ok) {
        return { ok: false, status: 409, error: `pool busy: ${targetPool}/${targetInstance}`, reason: acq.reason, route };
      }
      leases.push(acq.lease);
      selectedPools[targetPool] = targetInstance;
    }

    const jobId = this.#nextJobId();
    const autoDestroyMs = Math.max(200, Math.floor(Number(request.auto_destroy_ms) || this.defaultAutoDestroyMs));
    const claim = this.actorRegistry.claim(entry.key, {
      owner_type: ownerType,
      job_id: jobId,
      auto_destroy_ms: autoDestroyMs,
    });
    if (!claim.ok) {
      for (const l of leases) l.release();
      return { ok: false, status: 409, error: `actor unavailable: ${claim.reason}`, holder: claim.holder ?? null };
    }

    const rec = {
      job_id: jobId,
      actor_key: entry.key,
      owner_type: ownerType,
      state: 'working',
      selected_pools: selectedPools,
      matched_rule_id: route.matched_rule_id,
      leases,
      child: null,
      worker_pid: null,
      worker_endpoint: null,
      session_token: null,
      auto_destroy_ms: autoDestroyMs,
      created_at_ms: Date.now(),
      last_heartbeat_ms: Date.now(),
      exit_reason: null,
    };
    this.jobs.set(jobId, rec);

    // 内部详情预览：直接由主进程托管
    if (ownerType === 'internal_preview') {
      return {
        ok: true,
        status: 201,
        job: this.#formatJob(rec),
        route,
      };
    }

    // 外部程序调用：拉起独立子进程并移交句柄（严禁注入项目内部提示词）
    const sessionToken = randomBytes(16).toString('hex');
    rec.session_token = sessionToken;

    try {
      const ready = await this.#spawnWorker(rec, entry.dir);
      rec.worker_pid = ready.pid;
      rec.worker_endpoint = ready.endpoint;
      if (entry.occupancy) {
        entry.occupancy.worker_pid = ready.pid;
        entry.occupancy.worker_endpoint = ready.endpoint;
      }
      this.startHeartbeatLoop();
      return {
        ok: true,
        status: 201,
        job: {
          ...this.#formatJob(rec),
          session_token: sessionToken, // 移交给外部程序
        },
        route,
      };
    } catch (err) {
      this.#finalizeJob(rec, `spawn_failed: ${err?.message ?? err}`);
      return { ok: false, status: 500, error: err?.message ?? 'worker spawn failed' };
    }
  }

  #spawnWorker(rec, actorDir) {
    const env = buildSanitizedWorkerEnv({
      jobId: rec.job_id,
      actorKey: rec.actor_key,
      actorDir,
      sessionToken: rec.session_token,
      autoDestroyMs: rec.auto_destroy_ms,
    });

    const child = spawn(process.execPath, [this.workerScript], {
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    rec.child = child;
    rec.worker_pid = child.pid ?? null;

    return new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGKILL'); } catch {}
        rejectReady(new Error('worker ready timeout'));
      }, 5000);
      timer.unref?.();

      child.on('message', (msg) => {
        if (msg?.type === 'ready' && !settled) {
          settled = true;
          clearTimeout(timer);
          resolveReady(msg);
        } else if (msg?.type === 'exiting') {
          rec.exit_reason = msg.reason ?? 'exiting';
        }
      });

      child.once('exit', (code, signal) => {
        const reason = rec.exit_reason ?? `exit_${code ?? signal ?? 'unknown'}`;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          rejectReady(new Error(`worker exited before ready (${reason})`));
        }
        this.#finalizeJob(rec, reason);
      });
    });
  }

  heartbeatJob(jobId) {
    const rec = this.jobs.get(jobId);
    if (!rec || rec.state !== 'working') return { ok: false, error: 'job not active' };
    rec.last_heartbeat_ms = Date.now();
    const entry = this.actorRegistry.get(rec.actor_key);
    if (entry?.occupancy) entry.occupancy.last_heartbeat_ms = rec.last_heartbeat_ms;
    return { ok: true, job: this.#formatJob(rec) };
  }

  /** 主动销毁/释放任务（内部预览释放名额，外部 Worker 销毁子进程） */
  async releaseJob(jobId, reason = 'released') {
    const rec = this.jobs.get(jobId);
    if (!rec) return { ok: false, status: 404, error: 'job not found' };
    if (rec.state !== 'working') {
      return { ok: true, status: 200, job: this.#formatJob(rec), already_ended: true };
    }

    if (rec.owner_type === 'external_worker' && rec.child && !rec.child.killed && rec.child.exitCode === null) {
      rec.exit_reason = reason;
      if (rec.worker_endpoint && rec.session_token) {
        try {
          await fetch(`${rec.worker_endpoint}/destroy`, {
            method: 'DELETE',
            headers: { 'x-session-token': rec.session_token },
          });
        } catch {
          try { rec.child.kill('SIGTERM'); } catch {}
        }
      } else {
        try { rec.child.kill('SIGTERM'); } catch {}
      }

      // 等待子进程退出（最多 1s）
      await new Promise((resolveExit) => {
        if (!rec.child || rec.child.exitCode !== null) {
          resolveExit();
          return;
        }
        const t = setTimeout(() => {
          try { rec.child?.kill('SIGKILL'); } catch {}
          resolveExit();
        }, 1000);
        t.unref?.();
        rec.child.once('exit', () => {
          clearTimeout(t);
          resolveExit();
        });
      });
    }

    this.#finalizeJob(rec, reason);
    return { ok: true, status: 200, job: this.#formatJob(rec) };
  }

  /** 定期存活验证 & 超时回收 */
  async sweep(nowMs = Date.now()) {
    const reaped = [];
    for (const rec of this.jobs.values()) {
      if (rec.state !== 'working') continue;

      if (rec.owner_type === 'internal_preview') {
        if (nowMs - rec.last_heartbeat_ms >= rec.auto_destroy_ms) {
          this.#finalizeJob(rec, 'preview_heartbeat_timeout');
          reaped.push(rec.job_id);
        }
        continue;
      }

      if (rec.owner_type === 'external_worker') {
        const dead = !rec.child || rec.child.exitCode !== null || rec.child.killed;
        if (dead) {
          this.#finalizeJob(rec, rec.exit_reason ?? 'worker_dead');
          reaped.push(rec.job_id);
        } else if (rec.worker_endpoint) {
          try {
            const resp = await fetch(`${rec.worker_endpoint}/health`, { signal: AbortSignal.timeout(1000) });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            rec.last_heartbeat_ms = Date.now();
          } catch {
            try { rec.child.kill('SIGKILL'); } catch {}
            this.#finalizeJob(rec, 'heartbeat_lost');
            reaped.push(rec.job_id);
          }
        }
      }
    }
    return reaped;
  }

  #finalizeJob(rec, reason) {
    if (rec.state !== 'working') return;
    rec.state = 'ended';
    rec.exit_reason = reason;
    rec.child = null;
    for (const l of rec.leases) {
      l.release({ latencyMs: Date.now() - rec.created_at_ms });
    }
    rec.leases = [];
    this.actorRegistry.release(rec.actor_key, { jobId: rec.job_id });
  }

  async shutdown() {
    this.stopHeartbeatLoop();
    const activeIds = [...this.jobs.values()]
      .filter((r) => r.state === 'working')
      .map((r) => r.job_id);
    await Promise.all(activeIds.map((id) => this.releaseJob(id, 'gateway_shutdown')));
  }
}
