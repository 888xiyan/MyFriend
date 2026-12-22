#!/usr/bin/env python3
"""Keep a trained Needle archive loaded and answer JSON lines on stdin/stdout."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import warnings
from pathlib import Path

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault(
    "NEEDLE3_LIB_PATH",
    "/home/yhy/.cache/cactus-needle/v3/3.0.1/libneedle.so",
)

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from schema import SYSTEM  # noqa: E402


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def normalize_calls(calls: list | None) -> list[dict]:
    out = []
    for call in calls or []:
        out.append({
            "name": call.get("name"),
            "arguments": call.get("arguments") or {},
        })
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weights", required=True)
    parser.add_argument("--tools", default=str(ROOT / "tools.json"))
    args = parser.parse_args()

    from needle import Needle

    tools = json.loads(Path(args.tools).read_text(encoding="utf-8"))
    tools_json = json.dumps(tools, separators=(",", ":"), ensure_ascii=False)
    agent = Needle(
        tools=tools_json,
        system=SYSTEM,
        auto_date=False,
        weights=args.weights,
    )
    emit({
        "ok": True,
        "event": "ready",
        "weights": args.weights,
        "tools": args.tools,
        "system": SYSTEM,
    })

    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError as err:
                emit({"ok": False, "error": f"invalid json: {err}"})
                continue

            req_id = req.get("id")
            op = req.get("op") or "complete"
            if op == "close":
                emit({"id": req_id, "ok": True, "event": "closed"})
                break
            if op == "ping":
                emit({"id": req_id, "ok": True, "event": "pong"})
                continue
            if op != "complete":
                emit({"id": req_id, "ok": False, "error": f"unknown op: {op}"})
                continue

            query = str(req.get("query") or "")
            try:
                agent.reset()
                t0 = time.perf_counter()
                resp = agent.complete(query)
                dt_ms = (time.perf_counter() - t0) * 1000
                emit({
                    "id": req_id,
                    "ok": True,
                    "query": query,
                    "calls": normalize_calls(resp.get("function_calls")),
                    "held": normalize_calls(resp.get("suppressed_calls")),
                    "reasoning": resp.get("reasoning"),
                    "confidence": resp.get("confidence"),
                    "ms": round(dt_ms, 1),
                })
            except Exception as err:  # noqa: BLE001
                emit({"id": req_id, "ok": False, "error": str(err)})
    finally:
        agent.close()


if __name__ == "__main__":
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        main()
