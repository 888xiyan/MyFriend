/**
 * 阶段一端到端联调：关闭规则兜底，验证 4 类指令均由真模型返回。
 *
 * 用法：
 *   ENABLE_RULE_FALLBACK=false node src/test_phase1_e2e.mjs
 */

import { writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { createAvatarEngine } from './index.mjs';

const gatewayUrl = process.env.GATEWAY_URL ?? 'http://127.0.0.1:8769';
const llamaUrl = process.env.LLAMA_SERVER_URL ?? 'http://127.0.0.1:8081';
const schemaTrials = Number(process.env.SCHEMA_TRIALS ?? 20);

const CASES = [
  { name: 'command-left-raise', text: '把左手举过头顶', operation: 'command', slot1Called: false },
  { name: 'command-both-wave', text: '双手挥手打招呼', operation: 'command', slot1Called: false },
  { name: 'release-rest', text: '放松休息一下', operation: 'release', slot1Called: false },
  { name: 'chat-hello', text: '你好呀，今天好开心', operation: 'chat', slot1Called: true },
  { name: 'unsupported-flip', text: '原地后空翻三周', operation: 'unsupported', slot1Called: false },
];

function gpuMem() {
  try {
    const out = execSync('nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits', {
      encoding: 'utf8',
    }).trim();
    const [used, total] = out.split(',').map((s) => Number(s.trim()));
    return { usedMiB: used, totalMiB: total };
  } catch {
    return null;
  }
}

function rssMb() {
  return Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1));
}

function llamaRssMb() {
  try {
    const pid = execSync('pgrep -n llama-server', { encoding: 'utf8' }).trim();
    if (!pid) return null;
    const rssKb = Number(execSync(`ps -o rss= -p ${pid}`, { encoding: 'utf8' }).trim());
    return Number((rssKb / 1024).toFixed(1));
  } catch {
    return null;
  }
}

async function postMessage(text) {
  const started = performance.now();
  const res = await fetch(`${gatewayUrl}/api/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, interrupt: false }),
  });
  const latencyMs = performance.now() - started;
  const data = await res.json();
  return { status: res.status, latencyMs, data };
}

async function corsPreflight() {
  const res = await fetch(`${gatewayUrl}/api/message`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://127.0.0.1:5500',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
  return {
    status: res.status,
    allowOrigin: res.headers.get('access-control-allow-origin'),
    allowMethods: res.headers.get('access-control-allow-methods'),
  };
}

async function main() {
  const health = await fetch(`${gatewayUrl}/api/health`).then((r) => r.json());
  if (!health?.ok) throw new Error('gateway /api/health failed');
  if (health.fallbackEnabled) {
    throw new Error('阶段一验收要求 ENABLE_RULE_FALLBACK=false');
  }

  const cors = await corsPreflight();
  if (cors.allowOrigin !== '*') {
    throw new Error(`CORS 预检失败: ${JSON.stringify(cors)}`);
  }

  const results = [];
  for (const c of CASES) {
    const resp = await postMessage(c.text);
    const ok =
      resp.status === 200 &&
      resp.data?.ok === true &&
      resp.data?.operation === c.operation &&
      resp.data?.slot1Called === c.slot1Called &&
      resp.data?.slot0Source === 'llm-slot0' &&
      (c.operation !== 'chat' || resp.data?.slot1Source === 'llm-slot1');
    results.push({
      ...c,
      ok,
      status: resp.status,
      latencyMs: Number(resp.latencyMs.toFixed(2)),
      operation: resp.data?.operation,
      slot0Source: resp.data?.slot0Source,
      slot1Called: resp.data?.slot1Called,
      slot1Source: resp.data?.slot1Source ?? null,
      actions: resp.data?.actions ?? [],
      expression: resp.data?.expression ?? null,
      reply: resp.data?.reply ?? null,
      error: resp.data?.error ?? null,
    });
    if (!ok) {
      console.error('CASE_FAIL', results.at(-1), resp.data);
    } else {
      console.log('CASE_OK', c.name, `${resp.latencyMs.toFixed(1)}ms`, resp.data.operation);
    }
  }

  // Slot 0 JSON 合法率：直接打引擎客户端，关闭兜底
  const engine = createAvatarEngine({
    llamaServerUrl: llamaUrl,
    enableRuleFallback: false,
    llmTimeoutMs: 20000,
  });
  await engine.llmClient.probeHealth();
  let schemaOk = 0;
  const schemaLatencies = [];
  const prompts = CASES.map((c) => c.text);
  for (let i = 0; i < schemaTrials; i++) {
    const text = prompts[i % prompts.length];
    const started = performance.now();
    try {
      const planned = await engine.llmClient.planIntent(text, []);
      if (planned.source === 'llm-slot0' && planned.result && typeof planned.result === 'object') {
        schemaOk += 1;
      }
    } catch (err) {
      console.error('SCHEMA_TRIAL_FAIL', i, err?.message ?? err);
    }
    schemaLatencies.push(performance.now() - started);
  }
  const schemaRate = schemaOk / schemaTrials;

  // KV cache：同一 Slot 0 请求连打两次，比较 cached tokens
  const first = await engine.llmClient.planIntent('把左手举过头顶', []);
  const second = await engine.llmClient.planIntent('把左手举过头顶', []);

  const report = {
    at: new Date().toISOString(),
    gatewayUrl,
    llamaUrl,
    health,
    cors,
    cases: results,
    schemaTrials,
    schemaOk,
    schemaRate: Number(schemaRate.toFixed(4)),
    schemaAvgLatencyMs: Number(
      (schemaLatencies.reduce((a, b) => a + b, 0) / schemaLatencies.length).toFixed(2),
    ),
    kvCache: {
      first: first.metrics,
      second: second.metrics,
    },
    clientMetrics: engine.llmClient.snapshotMetrics(),
    memory: {
      testerRssMiB: rssMb(),
      llamaRssMiB: llamaRssMb(),
      gpu: gpuMem(),
    },
  };

  await writeFile(new URL('../models/docs/phase1-metrics.json', import.meta.url), JSON.stringify(report, null, 2));

  const casesOk = results.every((r) => r.ok);
  const slotSplitOk = results
    .filter((r) => r.operation !== 'chat')
    .every((r) => r.slot1Called === false);
  const pass = casesOk && slotSplitOk && schemaRate >= 0.99 && cors.allowOrigin === '*';

  console.log(JSON.stringify({ pass, schemaRate, casesOk, slotSplitOk, gpu: report.memory.gpu }, null, 2));
  if (!pass) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
