/**
 * 独立边缘设备 HTTP 服务（零 LLM 依赖）。
 *
 * 暴露接口：
 * - GET  /api/health    边缘自身健康与云端连接状态
 * - GET  /api/bodies    已注册身体的 CapabilityManifest 列表
 * - GET  /api/snapshot  低频语义状态快照 StateSnapshot
 * - POST /api/local     本地输入入口（D -> F -> G）
 * - POST /api/command   云端/外部统一信封入口（E -> F -> G）
 * - POST /api/release   高优先级释放/急停
 */

import { createServer } from 'node:http';
import { EdgeRuntime } from './runtime.mjs';

export class EdgeServer {
  constructor({ runtime = null } = {}) {
    this.runtime = runtime ?? new EdgeRuntime();
    this.server = null;
  }

  start({ host = '127.0.0.1', port = 8770 } = {}) {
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
          res.end(JSON.stringify({
            ok: true,
            role: 'edge',
            llmDependent: false,
            cloudState: this.runtime.cloudState,
            lastCloudError: this.runtime.lastCloudError,
            activeTasks: this.runtime.runningTasks.size,
          }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/bodies') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, bodies: this.runtime.hub.listManifests() }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/snapshot') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, snapshot: this.runtime.getOwnState() }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/local') {
          const body = await readJsonBody(req);
          const { receipt, preemptedReceipts, deduplicated } = this.runtime.submitLocal(body);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, receipt, preemptedReceipts, deduplicated }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/command') {
          const body = await readJsonBody(req);
          const { receipt, preemptedReceipts, deduplicated } = this.runtime.submitCloud(body);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, receipt, preemptedReceipts, deduplicated }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/release') {
          const { receipt, preemptedReceipts } = this.runtime.submitLocal({
            priority: 'user_interrupt',
            target_body: 'vrm_main',
            resources: ['body.whole'],
            operation: 'release',
            ttl_ms: 500,
            idempotent: true,
            payload: { action: 'release' },
          });
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, receipt, preemptedReceipts }));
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
    this.runtime.shutdown();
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
