/**
 * Agency 配置加载器：读取 myfriend.config.json 与 routes.json（纯 ESM、零重依赖）。
 * 缺失时回退至内置安全默认配置，禁止配置中出现明文密钥。
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FORBIDDEN_SECRET_KEYS = Object.freeze(['apiKey', 'api_key', 'secret', 'password', 'accessToken']);

export const DEFAULT_AGENCY_CONFIG = Object.freeze({
  schema_version: '1.0',
  active_actor: 'default@1.0.0',
  security: {
    allow_custom_code: false,
    actors_root: './actors',
  },
  pools: {
    fast: [
      { id: 'needle-r6', type: 'needle', enabled: true, allowConcurrent: false, maxConcurrency: 1, timeoutMs: 300, tags: ['local', 'reflex'] },
      { id: 'qwen-0.8b', type: 'llama', enabled: true, allowConcurrent: true, maxConcurrency: 2, timeoutMs: 2000, url: 'http://127.0.0.1:8081', tags: ['local', 'chinese'] },
    ],
    slow: [
      { id: 'qwen-4b-local', type: 'openai-compat', enabled: true, allowConcurrent: true, maxConcurrency: 2, timeoutMs: 10000, url: 'http://127.0.0.1:30000/v1', tags: ['local', 'complex'] },
    ],
    tts: [
      { id: 'edge-zh', type: 'edge-tts', enabled: true, allowConcurrent: true, maxConcurrency: 2, timeoutMs: 8000, voice: 'zh-CN-XiaoxiaoNeural', tags: ['cloud', 'chinese'] },
    ],
    encoder: [
      { id: 'det-24d', type: 'deterministic-24d', enabled: true, allowConcurrent: true, maxConcurrency: 16, timeoutMs: 50, tags: ['local'] },
    ],
  },
});

export const DEFAULT_ROUTES_CONFIG = Object.freeze({
  schema_version: '1.0',
  rules: [
    {
      id: 'reflex-short-cmd',
      match: { operation: 'command', complexity: 'low' },
      select: { fast: ['needle-r6', 'qwen-0.8b'], slow: [], tts: [], encoder: ['det-24d'] },
    },
    {
      id: 'complex-chat-default',
      match: { operation: 'chat' },
      select: { fast: ['qwen-0.8b'], slow: ['qwen-4b-local'], tts: ['edge-zh'], encoder: ['det-24d'] },
    },
  ],
  default: {
    fast: ['qwen-0.8b'],
    slow: ['qwen-4b-local'],
    tts: ['edge-zh'],
    encoder: ['det-24d'],
  },
});

function validateNoPlaintextSecrets(config) {
  const pools = config?.pools && typeof config.pools === 'object' ? config.pools : {};
  for (const [poolName, items] of Object.entries(pools)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      for (const badKey of FORBIDDEN_SECRET_KEYS) {
        if (item[badKey] !== undefined && item[badKey] !== null && item[badKey] !== '') {
          throw new Error(`Forbidden plaintext secret key "${badKey}" in pools.${poolName}[${item.id ?? '?'}]; use apiKeyEnv instead`);
        }
      }
    }
  }
}

export function loadAgencyConfig(configPath = resolve(ROOT, 'myfriend.config.json'), { rootDir = ROOT } = {}) {
  const fallbackExample = resolve(rootDir, 'myfriend.config.example.json');
  const chosen = existsSync(configPath)
    ? configPath
    : (existsSync(fallbackExample) ? fallbackExample : null);

  if (!chosen) {
    return {
      source: 'builtin-default',
      path: null,
      config: structuredClone(DEFAULT_AGENCY_CONFIG),
      actorsRoot: resolve(rootDir, DEFAULT_AGENCY_CONFIG.security.actors_root),
    };
  }

  const parsed = JSON.parse(readFileSync(chosen, 'utf8'));
  validateNoPlaintextSecrets(parsed);
  const config = {
    schema_version: parsed.schema_version ?? '1.0',
    active_actor: parsed.active_actor ?? 'default@1.0.0',
    security: {
      allow_custom_code: Boolean(parsed.security?.allow_custom_code),
      actors_root: parsed.security?.actors_root ?? './actors',
    },
    pools: parsed.pools ?? structuredClone(DEFAULT_AGENCY_CONFIG.pools),
  };

  return {
    source: chosen === configPath ? 'file' : 'example',
    path: chosen,
    config,
    actorsRoot: resolve(rootDir, config.security.actors_root),
  };
}

export function loadRoutesConfig(routesPath = resolve(ROOT, 'routes.json'), { rootDir = ROOT } = {}) {
  const fallbackExample = resolve(rootDir, 'routes.example.json');
  const chosen = existsSync(routesPath)
    ? routesPath
    : (existsSync(fallbackExample) ? fallbackExample : null);

  if (!chosen) {
    return {
      source: 'builtin-default',
      path: null,
      routes: structuredClone(DEFAULT_ROUTES_CONFIG),
    };
  }

  const parsed = JSON.parse(readFileSync(chosen, 'utf8'));
  return {
    source: chosen === routesPath ? 'file' : 'example',
    path: chosen,
    routes: {
      schema_version: parsed.schema_version ?? '1.0',
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      default: parsed.default && typeof parsed.default === 'object' ? parsed.default : {},
    },
  };
}
