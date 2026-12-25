/**
 * MyFriend 网关启动入口。默认监听 127.0.0.1:8769。
 *
 * 环境变量：
 * - GATEWAY_HOST / GATEWAY_PORT
 * - LLAMA_SERVER_URL          默认 http://127.0.0.1:8081
 * - ENABLE_RULE_FALLBACK      默认 false
 * - IDLE_RELEASE_MS           默认 300000
 * - WARMUP_ON_START           默认 true；仅在 llama-server 可达时预热
 * - REQUIRE_LLM               默认 false；true 时 llama 预热失败则退出
 * - ENABLE_NEEDLE             默认 true
 * - NEEDLE_PYTHON / NEEDLE_WEIGHTS / NEEDLE_TOOLS
 */

import { createAvatarEngine, EdgeTTSAdapter, FRAME_DT } from './index.mjs';
import { NeedleClient } from './semantic/needle_client.mjs';

const host = process.env.GATEWAY_HOST ?? '127.0.0.1';
const port = Number(process.env.GATEWAY_PORT ?? 8769);
const llamaServerUrl = process.env.LLAMA_SERVER_URL ?? 'http://127.0.0.1:8081';
const enableRuleFallback = process.env.ENABLE_RULE_FALLBACK === 'true';
const idleReleaseMs = Number(process.env.IDLE_RELEASE_MS ?? 5 * 60 * 1000);
const warmupOnStart = process.env.WARMUP_ON_START !== 'false';
const requireLlm = process.env.REQUIRE_LLM === 'true';
const enableNeedle = process.env.ENABLE_NEEDLE !== 'false';
const enableTTS = process.env.ENABLE_TTS !== 'false';
const actorVrmPath = process.env.ACTOR_VRM_PATH ?? null;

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

let needleClient = null;
if (enableNeedle) {
  needleClient = new NeedleClient();
  try {
    const needle = await needleClient.start();
    engine.gateway.attachNeedleClient(needleClient);
    console.log(`Needle ready: ${needle.weights}`);
  } catch (err) {
    console.error('Needle warmup failed:', err?.message ?? err);
    await needleClient.close();
    needleClient = null;
    console.error('Needle is the default planner; start aborted.');
    ticking = false;
    process.exit(1);
  }
}

if (enableTTS) {
  const ttsAdapter = new EdgeTTSAdapter();
  engine.gateway.attachTTSAdapter(ttsAdapter);
  ttsAdapter.start()
    .then((info) => console.log(`Edge TTS ready: voice=${info.voice}`))
    .catch((err) => console.warn(`Edge TTS unavailable (falling back to virtual subtitles): ${err?.message ?? err}`));
}

if (actorVrmPath) {
  engine.gateway.attachActorVrmPath(actorVrmPath);
  console.log(`Actor VRM: ${actorVrmPath}`);
}

await engine.gateway.startServer({ host, port });
console.log(`MyFriend gateway listening on http://${host}:${port}`);
console.log(`planner: ${engine.gateway.needleClient?.ready ? 'needle' : 'llm'}`);
console.log(`llama-server: ${llamaServerUrl}`);
console.log(`enableRuleFallback: ${enableRuleFallback}`);
console.log(`weightsMode: ${engine.weightsMode}`);
console.log(`assetMode: ${engine.assetMode}`);

if (warmupOnStart) {
  try {
    await engine.llmClient.probeHealth();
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
    } else if (lastErr) {
      throw lastErr;
    }
  } catch (err) {
    console.error('LLM warmup skipped or failed:', err?.message ?? err);
    if (requireLlm && !enableRuleFallback) {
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
