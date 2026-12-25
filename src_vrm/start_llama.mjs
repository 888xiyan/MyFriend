/**
 * 启动本地 llama-server（--parallel 2），供 Slot 0 / Slot 1 双 KV Cache 使用。
 *
 * 环境变量：
 * - LLAMA_SERVER_BIN  llama-server 路径
 * - MODEL_PATH        GGUF 权重路径
 * - LLAMA_HOST        默认 127.0.0.1
 * - LLAMA_PORT        默认 8081（本机 8080 常被其他服务占用）
 * - LLAMA_CTX         默认 16384（parallel=2 时每槽约 8K）
 * - LLAMA_NGL         GPU 层数，默认 99
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function firstExisting(paths) {
  return paths.find((p) => p && existsSync(p)) ?? null;
}

const bin = firstExisting([
  process.env.LLAMA_SERVER_BIN,
  resolve(ROOT, 'runtime/llama-b13501/llama-server'),
  resolve(ROOT, 'runtime/llama-server'),
]);
const model = firstExisting([
  process.env.MODEL_PATH,
  resolve(ROOT, 'models/llm/Qwen3.5-0.8B-Q8_0.gguf'),
  resolve(ROOT, 'models/llm/Qwen3.5-0.8B-Q4_K_M.gguf'),
]);

if (!bin) {
  console.error('找不到 llama-server。请先解压 runtime/llama-b13501/llama-server');
  process.exit(1);
}
if (!model) {
  console.error('找不到 GGUF 权重。请将模型放到 models/llm/');
  process.exit(1);
}

const host = process.env.LLAMA_HOST ?? '127.0.0.1';
const port = String(process.env.LLAMA_PORT ?? '8081');
const ctx = String(process.env.LLAMA_CTX ?? '16384');
const ngl = String(process.env.LLAMA_NGL ?? '99');

const args = [
  '-m', model,
  '--host', host,
  '--port', port,
  '--parallel', '2',
  '-c', ctx,
  '-ngl', ngl,
  '--flash-attn', 'on',
  '--jinja',
  '--reasoning', 'off',
  '--cache-prompt',
  '--no-webui',
];

const libDir = dirname(bin);
const child = spawn(bin, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    LD_LIBRARY_PATH: `${libDir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`,
  },
});

console.log(`llama-server starting: ${bin}`);
console.log(`model: ${model}`);
console.log(`listen: http://${host}:${port}  parallel=2  ctx=${ctx}  ngl=${ngl}`);

const shutdown = () => {
  if (!child.killed) child.kill('SIGTERM');
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 0);
});
