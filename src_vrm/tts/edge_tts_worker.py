#!/usr/bin/env python3
"""
Lightweight Edge TTS stdin/stdout JSONL worker.
Zero GPU VRAM required. Returns MP3 (base64) + Word/Sentence boundary events.
"""

import asyncio
import base64
import json
import sys

try:
    import edge_tts
except Exception as exc:  # pragma: no cover
    print(json.dumps({"ready": False, "error": f"edge_tts import failed: {exc}"}), flush=True)
    sys.exit(2)


async def synthesize_one(req: dict) -> dict:
    req_id = req.get("id")
    text = str(req.get("text") or "").strip()
    if not text:
        return {"id": req_id, "ok": False, "error": "empty text"}

    voice = str(req.get("voice") or "zh-CN-XiaoxiaoNeural")
    rate = str(req.get("rate") or "+0%")
    pitch = str(req.get("pitch") or "+0Hz")

    try:
        communicate = edge_tts.Communicate(
            text=text,
            voice=voice,
            rate=rate,
            pitch=pitch,
            boundary="WordBoundary",
        )
    except TypeError:
        communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
    audio_chunks: list[bytes] = []
    boundaries: list[dict] = []

    async for chunk in communicate.stream():
        ctype = chunk.get("type")
        if ctype == "audio":
            data = chunk.get("data")
            if data:
                audio_chunks.append(data)
        elif ctype in ("WordBoundary", "SentenceBoundary"):
            # Edge TTS offset/duration are in 100-nanosecond ticks -> divide by 10_000 for ms
            offset_ms = round(float(chunk.get("offset", 0)) / 10000.0, 2)
            duration_ms = round(float(chunk.get("duration", 0)) / 10000.0, 2)
            boundaries.append({
                "type": ctype,
                "text": str(chunk.get("text") or ""),
                "offsetMs": offset_ms,
                "durationMs": duration_ms,
            })

    audio_bytes = b"".join(audio_chunks)
    if not audio_bytes:
        return {"id": req_id, "ok": False, "error": "empty audio stream"}

    return {
        "id": req_id,
        "ok": True,
        "mimeType": "audio/mpeg",
        "voice": voice,
        "audioBase64": base64.b64encode(audio_bytes).decode("ascii"),
        "boundaries": boundaries,
    }


async def main() -> None:
    print(json.dumps({"ready": True, "provider": "edge", "version": getattr(edge_tts, "__version__", None)}), flush=True)
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            print(json.dumps({"id": None, "ok": False, "error": f"invalid json: {exc}"}), flush=True)
            continue
        if req.get("cmd") == "ping":
            print(json.dumps({"id": req.get("id"), "ok": True, "pong": True}), flush=True)
            continue
        try:
            resp = await synthesize_one(req)
        except Exception as exc:
            resp = {"id": req.get("id"), "ok": False, "error": str(exc)}
        print(json.dumps(resp, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
