/**
 * MyFriend 网关启动入口。默认监听 127.0.0.1:8769。
 *
 * 环境变量：
 * - GATEWAY_HOST / GATEWAY_PORT
 * - LLAMA_SERVER_URL          默认 http://127.0.0.1:8081
 * - ENABLE_RULE_FALLBACK      默认 false（阶段一端到端要求真模型）
 * - IDLE_RELEASE_MS           默认 300000
 * - WARMUP_ON_START           默认 true
 */

import { createAvatarEngine, FRAME_DT } from './index.mjs';

const host = process.env.GATEWAY_HOST ?? '127.0.0.1';
const port = Number(process.env.GATEWAY_PORT ?? 8769);
const llamaServerUrl = process.env.LLAMA_SERVER_URL ?? 'http://127.0.0.1:8081';
const enableRuleFallback = process.env.ENABLE_RULE_FALLBACK === 'true';
const idleReleaseMs = Number(process.env.IDLE_RELEASE_MS ?? 5 * 60 * 1000);
const warmupOnStart = process.env.WARMUP_ON_START !== 'false';

const engine = createAvatarEngine({
  llamaServerUrl,
  enableRuleFallback,
  idleReleaseMs,
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 20000),
});

let ticking = true;
const tick = () => {
  if (!ticking) return;
  const frame = engine.motionController.step(FRAME_DT);
  engine.telemetry.record(frame.telemetry);
  setTimeout(tick, FRAME_DT * 1000);
};
tick();

await engine.gateway.startServer({ host, port });
console.log(`MyFriend gateway listening on http://${host}:${port}`);
console.log(`llama-server: ${llamaServerUrl}`);
console.log(`enableRuleFallback: ${enableRuleFallback}`);
console.log(`weightsMode: ${engine.weightsMode}`);
console.log(`assetMode: ${engine.assetMode}`);

if (warmupOnStart) {
  const warmupDeadline = Date.now() + Number(process.env.WARMUP_WAIT_MS ?? 90000);
  let lastErr = null;
  while (Date.now() < warmupDeadline) {
    try {
      await engine.gateway.lifecycle.ensureReady();
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (enableRuleFallback) break;
      console.error('waiting for llama-server:', err?.message ?? err);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  if (!lastErr && engine.gateway.lifecycle.state === 'ready') {
    console.log('LLM warmup complete:', engine.gateway.lifecycle.state);
    console.log('metrics:', JSON.stringify(engine.llmClient.snapshotMetrics()));
  } else {
    console.error('LLM warmup failed:', lastErr?.message ?? lastErr);
    if (!enableRuleFallback) {
      ticking = false;
      await engine.gateway.close();
      process.exit(1);
    }
  }
}

const shutdown = async () => {
  ticking = false;
  await engine.gateway.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
