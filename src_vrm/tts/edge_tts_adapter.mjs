/**
 * Edge TTS 适配器（零显存，MP3 + Word/Sentence Boundary 字幕边界事件）。
 *
 * 与 NeedleClient 保持相同的轻量子进程 JSONL 模式，核心 Node 仓库零第三方依赖。
 * 若本地未安装 Python `edge-tts` 或网络超时，返回可降级信息，不阻塞网关启动。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

export function defaultEdgeTTSPython() {
  if (process.env.TTS_PYTHON) return process.env.TTS_PYTHON;
  if (process.env.PYTHON) return process.env.PYTHON;
  const localVenv = resolve(ROOT, '.venv/bin/python');
  if (existsSync(localVenv)) return localVenv;
  return 'python3';
}

export function defaultEdgeTTSVoice() {
  return process.env.EDGE_TTS_VOICE || 'zh-CN-XiaoxiaoNeural';
}

export function defaultEdgeTTSWorkerScript() {
  return resolve(HERE, 'edge_tts_worker.py');
}

/** 清洗待朗读文本：剥离表情/动作标签（[exp:xx]/[g:xx]/[act:xx]）、<think> 块与 Emoji，避免 TTS 念出表情 */
export function sanitizeTextForTTS(text) {
  return String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\[(?:exp|g|act):[a-zA-Z0-9_-]+\]/gi, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 根据字符长度粗估朗读时长（毫秒），用于无音频/网络超时降级字幕模式 */
export function estimateSpeechDurationMs(text, charsPerSec = 4.5) {
  const clean = sanitizeTextForTTS(text);
  if (!clean) return 0;
  return Math.max(400, Math.round((clean.length / Math.max(1, charsPerSec)) * 1000));
}

/** 降级模式下按标点切分虚拟字幕时间轴 */
export function createVirtualTimelineBoundaries(text, totalDurationMs = null) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  const total = totalDurationMs ?? estimateSpeechDurationMs(clean);
  const parts = clean.split(/(?<=[，。！？；,.!?;])/).map((s) => s.trim()).filter(Boolean);
  const segments = parts.length > 0 ? parts : [clean];
  const totalChars = segments.reduce((acc, s) => acc + s.length, 0) || 1;
  let offset = 0;
  return segments.map((seg) => {
    const dur = Math.max(120, Math.round((seg.length / totalChars) * total));
    const item = { type: 'VirtualBoundary', text: seg, offsetMs: offset, durationMs: dur };
    offset += dur;
    return item;
  });
}

export class EdgeTTSAdapter {
  #readyWaiter = null;

  constructor({
    python = defaultEdgeTTSPython(),
    voice = defaultEdgeTTSVoice(),
    workerScript = defaultEdgeTTSWorkerScript(),
    timeoutMs = 8000,
    startTimeoutMs = 8000,
  } = {}) {
    this.provider = 'edge';
    this.python = python;
    this.voice = voice;
    this.workerScript = workerScript;
    this.timeoutMs = timeoutMs;
    this.startTimeoutMs = startTimeoutMs;
    this.child = null;
    this.ready = false;
    this.lastError = null;
    this.readyInfo = null;
    this.nextId = 1;
    this.pending = new Map();
    this.#readyWaiter = null;
  }

  snapshot() {
    return {
      provider: this.provider,
      ready: this.ready,
      voice: this.voice,
      python: this.python,
      lastError: this.lastError,
      info: this.readyInfo,
    };
  }

  async start() {
    if (this.ready && this.child) return this.snapshot();
    if (!existsSync(this.workerScript)) {
      this.lastError = `Edge TTS worker script not found: ${this.workerScript}`;
      throw new Error(this.lastError);
    }

    await this.close();

    const child = spawn(this.python, ['-u', this.workerScript], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.ready = false;
    this.lastError = null;

    const rl = createInterface({ input: child.stdout });
    const startPromise = new Promise((resolveStart, rejectStart) => {
      const timer = setTimeout(() => {
        this.#readyWaiter = null;
        this.lastError = `Edge TTS worker start timeout after ${this.startTimeoutMs}ms`;
        rejectStart(new Error(this.lastError));
      }, this.startTimeoutMs);
      timer.unref?.();

      this.#readyWaiter = {
        resolve: (info) => {
          clearTimeout(timer);
          this.#readyWaiter = null;
          this.ready = true;
          this.readyInfo = info;
          resolveStart(this.snapshot());
        },
        reject: (err) => {
          clearTimeout(timer);
          this.#readyWaiter = null;
          this.ready = false;
          this.lastError = err?.message ?? String(err);
          rejectStart(err);
        },
      };
    });

    rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!this.ready && this.#readyWaiter) {
        if (msg.ready) this.#readyWaiter.resolve(msg);
        else this.#readyWaiter.reject(new Error(msg.error || 'Edge TTS worker failed to start'));
        return;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.ok) waiter.resolve(msg);
      else waiter.reject(new Error(msg.error || 'Edge TTS synthesis failed'));
    });

    child.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8').trim();
      if (txt) this.lastError = txt.slice(0, 300);
    });

    child.on('exit', (code) => {
      const err = new Error(this.lastError || `Edge TTS worker exited with code ${code}`);
      this.ready = false;
      this.child = null;
      if (this.#readyWaiter) {
        this.#readyWaiter.reject(err);
      }
      for (const [, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer);
        waiter.reject(err);
      }
      this.pending.clear();
    });

    return startPromise;
  }

  /**
   * 合成语音并返回音频与边界事件。
   * 支持 AbortSignal 取消与超时保护。
   */
  async synthesize({ text, voice = null, rate = '+0%', pitch = '+0Hz', signal = null } = {}) {
    const cleanText = sanitizeTextForTTS(text);
    if (!cleanText) {
      throw new Error('TTS text is empty');
    }
    if (signal?.aborted) {
      const err = new Error('TTS aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (!this.ready || !this.child) {
      await this.start();
    }

    const id = this.nextId++;
    return new Promise((resolveResp, rejectResp) => {
      const onAbort = () => {
        const waiter = this.pending.get(id);
        if (!waiter) return;
        this.pending.delete(id);
        clearTimeout(waiter.timer);
        const err = new Error('TTS aborted');
        err.name = 'AbortError';
        waiter.reject(err);
      };

      const timer = setTimeout(() => {
        const waiter = this.pending.get(id);
        if (!waiter) return;
        this.pending.delete(id);
        signal?.removeEventListener('abort', onAbort);
        const err = new Error(`Edge TTS timeout after ${this.timeoutMs}ms`);
        err.name = 'TimeoutError';
        waiter.reject(err);
      }, this.timeoutMs);
      timer.unref?.();

      const cleanupAndResolve = (val) => {
        signal?.removeEventListener('abort', onAbort);
        resolveResp({
          provider: this.provider,
          voice: val.voice ?? voice ?? this.voice,
          mimeType: val.mimeType ?? 'audio/mpeg',
          audioBase64: val.audioBase64,
          boundaries: Array.isArray(val.boundaries) ? val.boundaries : null,
        });
      };

      const cleanupAndReject = (err) => {
        signal?.removeEventListener('abort', onAbort);
        rejectResp(err);
      };

      this.pending.set(id, { timer, resolve: cleanupAndResolve, reject: cleanupAndReject });
      signal?.addEventListener('abort', onAbort, { once: true });

      const payload = JSON.stringify({
        id,
        text: cleanText,
        voice: voice ?? this.voice,
        rate,
        pitch,
      });
      this.child.stdin.write(`${payload}\n`, 'utf8');
    });
  }

  async close() {
    this.ready = false;
    const child = this.child;
    this.child = null;
    for (const [, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Edge TTS adapter closed'));
    }
    this.pending.clear();
    if (!child || child.killed) return;
    await new Promise((resolveClose) => {
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolveClose();
      }, 800);
      killTimer.unref?.();
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolveClose();
      });
      try { child.kill('SIGTERM'); } catch { resolveClose(); }
    });
  }
}
