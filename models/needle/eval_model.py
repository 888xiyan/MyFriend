#!/usr/bin/env python3
"""Evaluate Needle on frozen queries or a training JSONL."""

from __future__ import annotations

import argparse
import json
import os
import time
import warnings
from pathlib import Path

from schema import SYSTEM

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")
os.environ.setdefault(
    "NEEDLE3_LIB_PATH",
    "/home/yhy/.cache/cactus-needle/v3/3.0.1/libneedle.so",
)

ROOT = Path(__file__).resolve().parent


def load_cases(path: Path) -> list[dict]:
    if path.suffix == ".jsonl":
        cases = []
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                item = json.loads(line)
                cases.append({"query": item["query"], "expect": item.get("answers", [])})
        return cases
    payload = json.loads(path.read_text(encoding="utf-8"))
    return payload


def normalize_calls(calls: list | None) -> list[dict]:
    out = []
    for call in calls or []:
        out.append({
            "name": call.get("name"),
            "arguments": call.get("arguments") or {},
        })
    return out


def match_exact(expect: list, got: list) -> bool:
    if not expect:
        return not got
    if len(got) != 1 or len(expect) != 1:
        return False
    exp, pred = expect[0], got[0]
    if pred.get("name") != exp.get("name"):
        return False
    pred_args = pred.get("arguments") or {}
    for key, value in (exp.get("arguments") or {}).items():
        if pred_args.get(key) != value:
            return False
    # Optional height may be omitted in the label; extra unpredicted keys fail.
    extra = set(pred_args) - set(exp.get("arguments") or {})
    if extra:
        return False
    return True


def match_tool(expect: list, got: list) -> bool:
    if not expect:
        return not got
    if not got:
        return False
    return got[0].get("name") == expect[0].get("name")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--queries", default=str(ROOT / "eval_queries.json"))
    parser.add_argument("--tools", default=str(ROOT / "tools.json"))
    parser.add_argument("--weights", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    from needle import Needle

    tools = json.loads(Path(args.tools).read_text(encoding="utf-8"))
    tools_json = json.dumps(tools, separators=(",", ":"), ensure_ascii=False)
    cases = load_cases(Path(args.queries))
    if args.limit:
        cases = cases[: args.limit]

    kwargs = {"tools": tools_json, "system": SYSTEM, "auto_date": False}
    if args.weights:
        kwargs["weights"] = args.weights
    agent = Needle(**kwargs)

    rows = []
    latencies = []
    stats = {
        "n": len(cases),
        "exec_exact": 0,
        "intent_exact": 0,
        "exec_tool": 0,
        "intent_tool": 0,
        "refuse_n": 0,
        "refuse_exec_ok": 0,
        "refuse_intent_ok": 0,
        "held": 0,
    }
    try:
        for case in cases:
            agent.reset()
            t0 = time.perf_counter()
            resp = agent.complete(case["query"])
            dt_ms = (time.perf_counter() - t0) * 1000
            latencies.append(dt_ms)
            calls = normalize_calls(resp.get("function_calls"))
            held = normalize_calls(resp.get("suppressed_calls"))
            intent = calls or held
            expect = case.get("expect") or []
            exec_exact = match_exact(expect, calls)
            intent_exact = match_exact(expect, intent)
            exec_tool = match_tool(expect, calls)
            intent_tool = match_tool(expect, intent)
            stats["exec_exact"] += int(exec_exact)
            stats["intent_exact"] += int(intent_exact)
            stats["exec_tool"] += int(exec_tool)
            stats["intent_tool"] += int(intent_tool)
            stats["held"] += int(bool(held) and not calls)
            if not expect:
                stats["refuse_n"] += 1
                stats["refuse_exec_ok"] += int(exec_exact)
                stats["refuse_intent_ok"] += int(intent_exact)
            rows.append({
                "query": case["query"],
                "expect": expect,
                "calls": calls,
                "held": held,
                "exec_exact": exec_exact,
                "intent_exact": intent_exact,
                "reasoning": resp.get("reasoning"),
                "ms": round(dt_ms, 1),
            })
    finally:
        agent.close()

    latencies.sort()
    p95 = latencies[min(len(latencies) - 1, int(round(0.95 * (len(latencies) - 1))))] if latencies else 0
    summary = {
        **stats,
        "exec_exact_rate": round(stats["exec_exact"] / max(stats["n"], 1), 4),
        "intent_exact_rate": round(stats["intent_exact"] / max(stats["n"], 1), 4),
        "exec_tool_rate": round(stats["exec_tool"] / max(stats["n"], 1), 4),
        "intent_tool_rate": round(stats["intent_tool"] / max(stats["n"], 1), 4),
        "refuse_exec_error_rate": round(
            1 - stats["refuse_exec_ok"] / max(stats["refuse_n"], 1), 4
        ) if stats["refuse_n"] else 0,
        "refuse_intent_error_rate": round(
            1 - stats["refuse_intent_ok"] / max(stats["refuse_n"], 1), 4
        ) if stats["refuse_n"] else 0,
        "p95_ms": round(p95, 1),
        "weights": args.weights or "base",
        "queries": str(args.queries),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.out:
        Path(args.out).write_text(
            json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


if __name__ == "__main__":
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        main()
