#!/usr/bin/env node
/**
 * 外部调用独立演员子进程（Worker Host）。
 *
 * 安全红线：
 * - 严禁接收或注入任何项目内部系统/人设/few-shot 提示词（提示词由外部程序自主负责）。
 * - 自带 idle/TTL 超时自动销毁定时器，防止孤儿进程驻留。
 * - 仅绑定 127.0.0.1 随机端口，所有控制接口校验 x-session-token。
 */

import { createServer } from 'node:http';

const workerConfig = {
  jobId: process.env.WORKER_JOB_ID || 'unknown',
  actorKey: process.env.WORKER_ACTOR_KEY || 'default@1.0.0',
  actorDir: process.env.WORKER_ACTOR_DIR || '',
  sessionToken: process.env.WORKER_SESSION_TOKEN || '',
  autoDestroyMs: Math.max(200, Number(process.env.WORKER_AUTO_DESTROY_MS) || 60000),
  host: process.env.WORKER_HOST || '127.0.0.1',
  port: Number(process.env.WORKER_PORT || 0),
};

let lastActivityMs = Date.now();
let exiting = false;
let server = null;
let watchdogTimer = null;

function notifyParent(msg) {
  if (typeof process.send === 'function' && process.connected) {
    try {
      process.send(msg);
    } catch {
      // ignore IPC errors during shutdown
    }
  } else {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }
}

function exitCleanly(reason) {
  if (exiting) return;
  exiting = true;
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  notifyParent({ type: 'exiting', job_id: workerConfig.jobId, pid: process.pid, reason });
  const finish = () => process.exit(0);
  if (server) {
    server.close(finish);
    setTimeout(finish, 300).unref?.();
  } else {
    finish();
  }
}

function checkToken(req) {
  if (!workerConfig.sessionToken) return true;
  return req.headers['x-session-token'] === workerConfig.sessionToken;
}

function readJson(req) {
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

server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

  if (req.method === 'GET' && pathname === '/health') {
    const idleMs = Date.now() - lastActivityMs;
    res.writeHead(200);
    res.end(JSON.stringify({
      ok: true,
      job_id: workerConfig.jobId,
      actor_key: workerConfig.actorKey,
      pid: process.pid,
      idle_ms: idleMs,
      auto_destroy_ms: workerConfig.autoDestroyMs,
    }));
    return;
  }

  if (!checkToken(req)) {
    res.writeHead(401);
    res.end(JSON.stringify({ ok: false, error: 'invalid session token' }));
    return;
  }

  if (req.method === 'POST' && pathname === '/ping') {
    lastActivityMs = Date.now();
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, pid: process.pid, at: lastActivityMs }));
    return;
  }

  if (req.method === 'POST' && pathname === '/step') {
    lastActivityMs = Date.now();
    try {
      const body = await readJson(req);
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        job_id: workerConfig.jobId,
        actor_key: workerConfig.actorKey,
        received_seq: body.seq ?? null,
        at: lastActivityMs,
      }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ ok: false, error: err?.message ?? 'invalid json' }));
    }
    return;
  }

  if ((req.method === 'DELETE' || req.method === 'POST') && pathname === '/destroy') {
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, destroying: true, pid: process.pid }));
    setImmediate(() => exitCleanly('destroyed'));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, error: 'Not found' }));
});

const checkIntervalMs = Math.max(80, Math.min(2000, Math.floor(workerConfig.autoDestroyMs / 4)));
watchdogTimer = setInterval(() => {
  if (Date.now() - lastActivityMs >= workerConfig.autoDestroyMs) {
    exitCleanly('auto_destroy_timeout');
  }
}, checkIntervalMs);
watchdogTimer.unref?.();

process.on('SIGTERM', () => exitCleanly('sigterm'));
process.on('SIGINT', () => exitCleanly('sigint'));

server.listen(workerConfig.port, workerConfig.host, () => {
  const addr = server.address();
  const endpoint = `http://${workerConfig.host}:${addr.port}`;
  notifyParent({
    type: 'ready',
    job_id: workerConfig.jobId,
    actor_key: workerConfig.actorKey,
    pid: process.pid,
    port: addr.port,
    endpoint,
    auto_destroy_ms: workerConfig.autoDestroyMs,
  });
});
