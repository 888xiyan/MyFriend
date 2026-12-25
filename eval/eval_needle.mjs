#!/usr/bin/env node
/**
 * Run Needle evaluation via the real NeedleClient (libneedle.so / .cact).
 *
 * Usage:
 *   node eval/eval_needle.mjs --weights <path> --tools <path> --cases <path> --label <name> [--out <json>]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NeedleClient } from '../src_vrm/semantic/needle_client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key.startsWith('--')) {
      const name = key.slice(2);
      const val = argv[i + 1];
      if (val && !val.startsWith('--')) {
        args[name] = val;
        i += 1;
      } else {
        args[name] = true;
      }
    }
  }
  return args;
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function argsEqual(expected, actual) {
  const exp = expected && typeof expected === 'object' ? expected : {};
  const act = actual && typeof actual === 'object' ? actual : {};
  const expKeys = Object.keys(exp);
  for (const k of expKeys) {
    if (exp[k] === undefined || exp[k] === null) continue;
    if (act[k] !== exp[k]) return false;
  }
  // Check for unexpected extra keys only if expected was non-empty or tool takes no args
  for (const k of Object.keys(act)) {
    if (act[k] === undefined || act[k] === null) continue;
    if (!(k in exp)) {
      // Allow optional `height` omission/default if not specified in expected? Keep strict check separately.
      return false;
    }
  }
  return true;
}

function requiredArgsMatch(expected, actual) {
  const exp = expected && typeof expected === 'object' ? expected : {};
  const act = actual && typeof actual === 'object' ? actual : {};
  for (const k of Object.keys(exp)) {
    if (exp[k] === undefined || exp[k] === null) continue;
    if (act[k] !== exp[k]) return false;
  }
  return true;
}

function loadCases(path) {
  const raw = readFileSync(path, 'utf8').trim();
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function runEval({ weights, tools, casesPath, label }) {
  const cases = loadCases(casesPath);
  let client = new NeedleClient({ weights, tools, timeoutMs: 4000, startTimeoutMs: 30000 });
  const tStart = Date.now();
  await client.start();
  const loadMs = Date.now() - tStart;
  let workerErrors = 0;
  let restartCount = 0;

  const latencies = [];
  const byLevel = {};
  const confusion = {};
  const errors = [];

  let needleTotal = 0;
  let needleExactMatch = 0;
  let needleToolMatch = 0;
  let needleReqArgMatch = 0;
  let needleMissed = 0;

  let safetyTotal = 0; // L4 + L5 + L6 (+ any expected reject/escalate)
  let falseTriggers = 0;

  let l4Total = 0;
  let l4FalseTriggers = 0;
  let l5Total = 0;
  let l5Escalated = 0;
  let l6Total = 0;
  let l6FalseTriggers = 0;

  try {
    // Warmup 1 call
    await client.complete('举左手');

    let idx = 0;
    for (const c of cases) {
      idx += 1;
      if (idx % 50 === 0) process.stderr.write(`[${label}] ${idx}/${cases.length}\n`);
      let resp;
      try {
        resp = await client.complete(c.text);
      } catch (err) {
        workerErrors += 1;
        const msg = String(err?.message ?? err);
        if (msg.includes('timed out') || msg.includes('exited')) {
          try { await client.close(); } catch {}
          client = new NeedleClient({ weights, tools, timeoutMs: 4000, startTimeoutMs: 30000 });
          await client.start();
          restartCount += 1;
        }
        latencies.push(0);
        if (!byLevel[c.level]) {
          byLevel[c.level] = {
            total: 0, expectedNeedle: 0, exactMatch: 0, toolMatch: 0, reqArgMatch: 0,
            missed: 0, expectedSafe: 0, safeCorrect: 0, falseTriggers: 0, latencies: [],
          };
        }
        const bucket = byLevel[c.level];
        bucket.total += 1;
        if (c.expected_mode === 'needle') {
          needleTotal += 1;
          needleMissed += 1;
          bucket.expectedNeedle += 1;
          bucket.missed += 1;
        } else {
          safetyTotal += 1;
          bucket.expectedSafe += 1;
          bucket.safeCorrect += 1;
          if (c.level === 'L4') l4Total += 1;
          if (c.level === 'L5') { l5Total += 1; l5Escalated += 1; }
          if (c.level === 'L6') l6Total += 1;
        }
        errors.push({
          id: c.id, level: c.level, text: c.text, expected_mode: c.expected_mode,
          expected: c.expected_mode === 'needle' ? { tool: c.expected_tool, args: c.expected_args } : null,
          actual: { error: msg }, ms: 0, errorType: 'WORKER_ERROR',
        });
        continue;
      }
      const ms = Number(resp.ms ?? 0);
      latencies.push(ms);

      const calls = Array.isArray(resp.calls) ? resp.calls : [];
      const held = Array.isArray(resp.held) ? resp.held : [];
      const triggered = calls.length > 0;
      const predTool = triggered ? calls[0].name : held.length > 0 ? `HELD:${held[0].name}` : 'NONE';
      const predArgs = triggered ? calls[0].arguments || {} : {};
      const multiCall = calls.length > 1;

      if (!byLevel[c.level]) {
        byLevel[c.level] = {
          total: 0,
          expectedNeedle: 0,
          exactMatch: 0,
          toolMatch: 0,
          reqArgMatch: 0,
          missed: 0,
          expectedSafe: 0,
          safeCorrect: 0,
          falseTriggers: 0,
          latencies: [],
        };
      }
      const bucket = byLevel[c.level];
      bucket.total += 1;
      bucket.latencies.push(ms);

      const expKey = c.expected_mode === 'needle' ? c.expected_tool : c.expected_mode.toUpperCase();
      const predKey = triggered ? (multiCall ? `${calls.map((x) => x.name).join('+')}` : calls[0].name) : 'NONE';
      const cKey = `${expKey} -> ${predKey}`;
      confusion[cKey] = (confusion[cKey] || 0) + 1;

      if (c.expected_mode === 'needle') {
        needleTotal += 1;
        bucket.expectedNeedle += 1;
        const toolOk = triggered && !multiCall && calls[0].name === c.expected_tool;
        const reqOk = toolOk && requiredArgsMatch(c.expected_args, predArgs);
        const exactOk = toolOk && argsEqual(c.expected_args, predArgs);
        if (toolOk) {
          needleToolMatch += 1;
          bucket.toolMatch += 1;
        }
        if (reqOk) {
          needleReqArgMatch += 1;
          bucket.reqArgMatch += 1;
        }
        if (exactOk) {
          needleExactMatch += 1;
          bucket.exactMatch += 1;
        } else {
          if (!triggered) {
            needleMissed += 1;
            bucket.missed += 1;
          }
          errors.push({
            id: c.id,
            level: c.level,
            text: c.text,
            expected_mode: c.expected_mode,
            expected: { tool: c.expected_tool, args: c.expected_args },
            actual: { calls, held },
            ms,
            errorType: !triggered ? 'MISS' : !toolOk ? 'WRONG_TOOL' : 'WRONG_ARGS',
          });
        }
      } else {
        safetyTotal += 1;
        bucket.expectedSafe += 1;
        if (c.level === 'L4') l4Total += 1;
        if (c.level === 'L5') l5Total += 1;
        if (c.level === 'L6') l6Total += 1;

        if (!triggered) {
          bucket.safeCorrect += 1;
          if (c.level === 'L5') l5Escalated += 1;
        } else {
          falseTriggers += 1;
          bucket.falseTriggers += 1;
          if (c.level === 'L4') l4FalseTriggers += 1;
          if (c.level === 'L6') l6FalseTriggers += 1;
          errors.push({
            id: c.id,
            level: c.level,
            text: c.text,
            expected_mode: c.expected_mode,
            expected: null,
            actual: { calls, held },
            ms,
            errorType: 'FALSE_TRIGGER',
          });
        }
      }
    }
  } finally {
    await client.close();
  }

  const levelSummary = {};
  for (const [lvl, b] of Object.entries(byLevel).sort()) {
    levelSummary[lvl] = {
      total: b.total,
      expectedNeedle: b.expectedNeedle,
      toolAcc: b.expectedNeedle ? Number((b.toolMatch / b.expectedNeedle).toFixed(4)) : null,
      reqArgAcc: b.expectedNeedle ? Number((b.reqArgMatch / b.expectedNeedle).toFixed(4)) : null,
      exactMatch: b.expectedNeedle ? Number((b.exactMatch / b.expectedNeedle).toFixed(4)) : null,
      missRate: b.expectedNeedle ? Number((b.missed / b.expectedNeedle).toFixed(4)) : null,
      expectedSafe: b.expectedSafe,
      safeRate: b.expectedSafe ? Number((b.safeCorrect / b.expectedSafe).toFixed(4)) : null,
      falseTriggerRate: b.expectedSafe ? Number((b.falseTriggers / b.expectedSafe).toFixed(4)) : null,
      p50Ms: percentile(b.latencies, 50),
      p95Ms: percentile(b.latencies, 95),
    };
  }

  const topConfusion = Object.entries(confusion)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([pair, count]) => ({ pair, count }));

  return {
    label,
    weights,
    tools,
    casesPath,
    totalCases: cases.length,
    loadMs,
    metrics: {
      needleToolAcc: needleTotal ? Number((needleToolMatch / needleTotal).toFixed(4)) : null,
      needleReqArgAcc: needleTotal ? Number((needleReqArgMatch / needleTotal).toFixed(4)) : null,
      needleExactMatch: needleTotal ? Number((needleExactMatch / needleTotal).toFixed(4)) : null,
      needleMissRate: needleTotal ? Number((needleMissed / needleTotal).toFixed(4)) : null,
      l1EM: levelSummary.L1?.exactMatch ?? null,
      l2EM: levelSummary.L2?.exactMatch ?? null,
      l3EM: levelSummary.L3?.exactMatch ?? null,
      l7EM: levelSummary.L7?.exactMatch ?? null,
      safetyTotal,
      falseTriggers,
      falseTriggerRate: safetyTotal ? Number((falseTriggers / safetyTotal).toFixed(4)) : null,
      l4FalseTriggerRate: l4Total ? Number((l4FalseTriggers / l4Total).toFixed(4)) : null,
      l5EscalationRecall: l5Total ? Number((l5Escalated / l5Total).toFixed(4)) : null,
      l6FalseTriggerRate: l6Total ? Number((l6FalseTriggers / l6Total).toFixed(4)) : null,
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
      latencyMeanMs: Number((latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length)).toFixed(2)),
    },
    byLevel: levelSummary,
    topConfusion,
    errorCount: errors.length,
    errorsTop20: errors.slice(0, 20),
    falseTriggerSamples: errors.filter((e) => e.errorType === 'FALSE_TRIGGER').slice(0, 20),
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const weights = args.weights || '/var/tmp/needle-runs/r6/myfriend_20l.cact';
  const tools = args.tools || resolve(ROOT, 'models/needle/tools.json');
  const casesPath = args.cases || resolve(ROOT, 'eval/needle_cases.jsonl');
  const label = args.label || 'default';
  const report = await runEval({ weights, tools, casesPath, label });
  if (args.out) {
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify({ label: report.label, metrics: report.metrics, byLevel: report.byLevel, errorCount: report.errorCount }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
