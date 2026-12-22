#!/usr/bin/env python3
"""Merge a LoRA adapter into the local Needle 3 checkpoint and write a .cact archive."""

from __future__ import annotations

import argparse
import os

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default="/home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors")
    parser.add_argument("--lora", required=True)
    parser.add_argument("--base-archive", default="/home/yhy/Projects/Needle-3/weights/needle3.cact")
    parser.add_argument("--layers", type=int, default=0)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    import jax.numpy as jnp
    from needle.model.architecture import effective_kv_window
    from needle.model.checkpoints import read_adapter
    from needle.model.export import read_tokenizer_blob, write_export
    from needle.model.finetune import merge_lora, rung
    from needle.model.quantize import WEIGHT_BITS
    from needle.model.run import load_checkpoint

    params, config, _ = load_checkpoint(args.checkpoint, return_run=True)
    adapter = read_adapter(args.lora)
    lora = {
        tuple(key.split("/")): {"A": jnp.asarray(value["A"]), "B": jnp.asarray(value["B"])}
        for key, value in adapter["lora"].items()
    }
    params = merge_lora(params, lora, adapter["scale"])
    layers = args.layers or None
    params, config = rung(params, config, layers)
    info = write_export(
        params,
        config,
        args.out,
        bits=WEIGHT_BITS,
        tokenizer=read_tokenizer_blob(args.base_archive),
        kv_window=effective_kv_window(config),
    )
    print(f"wrote {info['path']} {info['bytes'] / 1e6:.2f} MB {info['tensors']} tensors")


if __name__ == "__main__":
    main()
