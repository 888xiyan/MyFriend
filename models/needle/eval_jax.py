#!/usr/bin/env python3
"""Score merged LoRA weights with JAX greedy decode, bypassing engine repair."""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")

ROOT = Path(__file__).resolve().parent
CALL_RE = re.compile(r"<tool_call>(.*?)</tool_call>", re.S)


def load_cases(path: Path) -> list[dict]:
    if path.suffix == ".jsonl":
        cases = []
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                item = json.loads(line)
                cases.append({
                    "query": item["query"],
                    "expect": item.get("answers", []),
                    "tools": item.get("tools"),
                    "system": item.get("system"),
                })
        return cases
    tools = json.loads((ROOT / "tools.json").read_text(encoding="utf-8"))
    from schema import SYSTEM
    return [
        {"query": item["query"], "expect": item.get("expect") or [], "tools": tools, "system": SYSTEM}
        for item in json.loads(path.read_text(encoding="utf-8"))
    ]


def parse_calls(text: str) -> list[dict]:
    match = CALL_RE.search(text or "")
    if not match:
        return []
    try:
        payload = json.loads(match.group(1))
    except json.JSONDecodeError:
        return []
    if not isinstance(payload, list):
        return []
    return [{"name": c.get("name"), "arguments": c.get("arguments") or {}} for c in payload if isinstance(c, dict)]


def match_exact(expect: list, got: list) -> bool:
    if not expect:
        return not got
    if len(got) != 1 or len(expect) != 1:
        return False
    exp, pred = expect[0], got[0]
    if pred.get("name") != exp.get("name"):
        return False
    pred_args = pred.get("arguments") or {}
    exp_args = exp.get("arguments") or {}
    if pred_args != exp_args:
        return False
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--queries", default=str(ROOT / "train.jsonl"))
    parser.add_argument("--checkpoint", default="/home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors")
    parser.add_argument("--lora", required=True)
    parser.add_argument("--out", default="")
    parser.add_argument("--quant", action="store_true", help="Score W4 STE weights, matching train/export")
    parser.add_argument("--max-new-tokens", type=int, default=128)
    args = parser.parse_args()

    import jax
    import jax.numpy as jnp
    from needle.model.architecture import SimpleAttentionNetwork
    from needle.model.checkpoints import read_adapter
    from needle.model.finetune import merge_lora, render_example
    from needle.model.run import load_checkpoint
    from needle.model.tokenizer import BOS_ID, EOS_ID, PAD_ID, get_tokenizer

    params, config, _ = load_checkpoint(args.checkpoint, return_run=True)
    adapter = read_adapter(args.lora)
    lora = {
        tuple(key.split("/")): {"A": jnp.asarray(value["A"]), "B": jnp.asarray(value["B"])}
        for key, value in adapter["lora"].items()
    }
    params = merge_lora(params, lora, adapter["scale"])
    if args.quant:
        from needle.model.quantize import WEIGHT_BITS, configure_deploy, cq_ste_params
        configure_deploy(act_bits=getattr(config, "act_bits", 8), kv_bits=getattr(config, "kv_bits", 8))
        params = cq_ste_params(params, WEIGHT_BITS)
    model = SimpleAttentionNetwork(config)
    tokenizer = get_tokenizer(config.vocab_size)

    @jax.jit
    def decode_fn(weights, tokens):
        return model.apply({"params": weights}, tokens, quant=args.quant)

    def generate_greedy(prompt: str) -> str:
        prompt_ids = [BOS_ID] + tokenizer.encode(prompt)
        buf_len = min(model.config.max_seq_len, len(prompt_ids) + args.max_new_tokens)
        if len(prompt_ids) >= buf_len:
            raise ValueError(f"Prompt ({len(prompt_ids)} tokens) does not fit in max_seq_len={model.config.max_seq_len}")
        buffer = jnp.full((1, buf_len), PAD_ID, dtype=jnp.int32)
        buffer = buffer.at[0, :len(prompt_ids)].set(jnp.array(prompt_ids, dtype=jnp.int32))
        generated = []
        for pos in range(len(prompt_ids) - 1, buf_len - 1):
            logits = decode_fn(params, buffer)[0, pos]
            next_token = int(jnp.argmax(logits))
            if next_token == EOS_ID:
                break
            generated.append(next_token)
            buffer = buffer.at[0, pos + 1].set(next_token)
        return tokenizer.decode(generated)

    rows = []
    ok = 0
    cases = load_cases(Path(args.queries))
    for case in cases:
        prompt, _ = render_example({
            "query": case["query"],
            "tools": case["tools"],
            "system": case.get("system") or "",
        })
        text = generate_greedy(prompt)
        got = parse_calls(text)
        hit = match_exact(case["expect"], got)
        ok += int(hit)
        rows.append({"query": case["query"], "expect": case["expect"], "got": got, "ok": hit, "raw": text})
        print(("OK  " if hit else "MISS"), case["query"], "->", got, flush=True)

    summary = {
        "n": len(cases),
        "exact": ok,
        "exact_rate": round(ok / max(len(cases), 1), 4),
        "lora": args.lora,
        "quant": bool(args.quant),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.out:
        Path(args.out).write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
