/**
 * 本地 Needle 反射弧客户端：拉起常驻 Python 进程，加载训练后的 .cact。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function defaultNeedlePython() {
  return process.env.NEEDLE_PYTHON || '/var/tmp/needle3-train/bin/python';
}

export function defaultNeedleWeights() {
  if (process.env.NEEDLE_WEIGHTS) return process.env.NEEDLE_WEIGHTS;
  const candidates = [
    '/var/tmp/needle-runs/r6/myfriend_20l.cact',
    '/var/tmp/needle-runs/r3/myfriend.cact',
    resolve(ROOT, 'models/needle/myfriend.cact'),
  ];
  return candidates.find((path) => existsSync(path)) ?? candidates[1];
}

export function defaultNeedleTools() {
  return process.env.NEEDLE_TOOLS || resolve(ROOT, 'models/needle/tools.json');
}

export function defaultNeedleServeScript() {
  return resolve(ROOT, 'models/needle/serve.py');
}

export class NeedleClient {
  #readyWaiter = null;

  constructor({
    python = defaultNeedlePython(),
    weights = defaultNeedleWeights(),
    tools = defaultNeedleTools(),
    serveScript = defaultNeedleServeScript(),
    timeoutMs = 15000,
    startTimeoutMs = 60000,
  } = {}) {
    this.python = python;
    this.weights = weights;
    this.tools = tools;
    this.serveScript = serveScript;
    this.timeoutMs = timeoutMs;
    this.startTimeoutMs = startTimeoutMs;
    this.child = null;
    this.ready = false;
    this.lastError = null;
    this.nextId = 1;
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.readyInfo = null;
    this.#readyWaiter = null;
  }

  snapshot() {
    return {
      ready: this.ready,
      python: this.python,
      weights: this.weights,
      tools: this.tools,
      lastError: this.lastError,
      info: this.readyInfo,
    };
  }

  async start() {
    if (this.ready && this.child) return this.snapshot();
    if (!existsSync(this.python)) {
      throw new Error(`Needle Python not found: ${this.python}`);
    }
    if (!existsSync(this.weights)) {
      throw new Error(`Needle weights not found: ${this.weights}`);
    }
    if (!existsSync(this.serveScript)) {
      throw new Error(`Needle serve script not found: ${this.serveScript}`);
    }

    await this.close();

    const child = spawn(this.python, ['-u', this.serveScript, '--weights', this.weights, '--tools', this.tools], {
      cwd: ROOT,
      env: {
        ...process.env,
        NEEDLE_TELEMETRY: '0',
        DO_NOT_TRACK: '1',
        HF_HUB_OFFLINE: '1',
        NEEDLE3_LIB_PATH: process.env.NEEDLE3_LIB_PATH || '/home/yhy/.cache/cactus-needle/v3/3.0.1/libneedle.so',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) console.error(`[needle] ${text}`);
    });
    child.on('exit', (code, signal) => {
      this.ready = false;
      this.lastError = `needle worker exited code=${code} signal=${signal}`;
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error(this.lastError));
      }
      this.pending.clear();
      if (this.child === child) this.child = null;
    });

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => this.#onLine(line));

    const ready = await this.#waitForReady();
    this.ready = true;
    this.readyInfo = ready;
    this.lastError = null;
    return this.snapshot();
  }

  async complete(query) {
    if (!this.ready || !this.child) {
      throw new Error(this.lastError || 'Needle worker is not ready');
    }
    const run = this.queue.then(() => this.#request({ op: 'complete', query: String(query ?? '') }));
    this.queue = run.catch(() => {});
    return run;
  }

  async close() {
    const child = this.child;
    this.ready = false;
    this.child = null;
    if (!child) return;
    try {
      child.stdin.write(`${JSON.stringify({ op: 'close' })}\n`);
    } catch {
      // Worker may already be gone.
    }
    await new Promise((resolveClose) => {
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        resolveClose();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveClose();
      });
    });
  }

  #onLine(line) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    if (payload?.event === 'ready' && this.#readyWaiter) {
      this.#readyWaiter.resolve(payload);
      this.#readyWaiter = null;
      return;
    }
    const id = payload?.id;
    if (id == null || !this.pending.has(id)) return;
    const waiter = this.pending.get(id);
    this.pending.delete(id);
    if (payload.ok) waiter.resolve(payload);
    else waiter.reject(new Error(payload.error || 'Needle request failed'));
  }

  #waitForReady() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#readyWaiter = null;
        reject(new Error(`Needle worker start timed out after ${this.startTimeoutMs} ms`));
      }, this.startTimeoutMs);
      this.#readyWaiter = {
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.child.once('exit', (code, signal) => {
        if (!this.#readyWaiter) return;
        clearTimeout(timer);
        this.#readyWaiter = null;
        reject(new Error(`Needle worker exited before ready code=${code} signal=${signal}`));
      });
    });
  }

  #request(body) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Needle request timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
}
