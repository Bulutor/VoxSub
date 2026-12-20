#!/usr/bin/env python3
"""VoxSub persistent faster-whisper worker.

The desktop app keeps this process alive so the ASR model is loaded at most
once. Protocol is one JSON object per line on stdin/stdout:

  {"type":"load","model":"medium","device":"cuda","compute_type":"float16","model_dir":"..."}
  {"type":"transcribe","id":1,"input":"...","output":"...","language":"en", ...}
  {"type":"unload"}
  {"type":"status"}
  {"type":"shutdown"}
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

# transcribe.py configures CUDA DLL search paths at import time.
import transcribe as worker  # noqa: E402


class Session:
    def __init__(self) -> None:
        self.model = None
        self.key = None
        self.device = None
        self.compute_type = None
        self.loaded_at = 0.0
        self.last_used = 0.0
        self.error = None

    def status(self) -> dict:
        now = time.time()
        loaded = self.model is not None
        return {
            "state": "loaded" if loaded else "cooling",
            "model": self.key[0] if self.key else None,
            "device": self.device,
            "compute_type": self.compute_type,
            "loaded_seconds": round(now - self.loaded_at, 1) if loaded else 0,
            "idle_seconds": round(now - self.last_used, 1) if loaded and self.last_used else 0,
            "error": self.error,
        }

    def unload(self) -> dict:
        if self.model is not None:
            del self.model
            self.model = None
        self.key = None
        self.device = None
        self.compute_type = None
        self.loaded_at = 0.0
        self.last_used = 0.0
        gc.collect()
        return self.status()

    def load(self, req: dict) -> dict:
        model_dir = str(Path(req["model_dir"]).resolve()) if req.get("model_dir") else None
        key = (
            req.get("model", "small"),
            req.get("device", "auto"),
            req.get("compute_type", "int8"),
            model_dir,
        )
        if self.model is not None and self.key == key:
            self.last_used = time.time()
            return self.status()
        self.unload()
        args = SimpleNamespace(
            model=key[0],
            device=key[1],
            compute_type=key[2],
            model_dir=key[3],
            cpu_threads=int(req.get("cpu_threads") or 0),
        )
        started = time.time()
        try:
            model, device, compute_type = worker.build_model(args)
        except Exception as exc:
            self.error = str(exc)
            raise
        self.model = model
        self.key = key
        self.device = device
        self.compute_type = compute_type
        self.loaded_at = time.time()
        self.last_used = time.time()
        self.error = None
        return {
            **self.status(),
            "load_seconds": round(time.time() - started, 2),
        }

    def transcribe(self, req: dict) -> dict:
        loaded = self.load(req)
        started = time.time()
        src = Path(req["input"])
        if not src.exists():
            raise FileNotFoundError(f"input not found: {src}")
        out = Path(req["output"])
        out.parent.mkdir(parents=True, exist_ok=True)
        language = req.get("language") or "auto"
        language = None if language == "auto" else language
        vad_filter = bool(req.get("vad_filter", True))
        vad_parameters = req.get("vad_parameters") or {"min_silence_duration_ms": 500}
        segments, info = self.model.transcribe(
            str(src),
            language=language,
            task="transcribe",
            beam_size=int(req.get("beam_size") or 5),
            vad_filter=vad_filter,
            vad_parameters=vad_parameters,
            word_timestamps=False,
            condition_on_previous_text=False,
        )
        rows = []
        for seg in segments:
            text = str(seg.text or "").strip()
            if not text:
                continue
            rows.append({
                "id": len(rows) + 1,
                "start": round(float(seg.start), 3),
                "end": round(float(seg.end), 3),
                "text": text,
            })
        if not rows:
            raise RuntimeError("faster-whisper produced no timed segments")
        blocks = []
        for row in rows:
            blocks.append(f"{row['id']}\n{worker.ts(row['start'])} --> {worker.ts(row['end'])}\n{row['text']}")
        out.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")
        self.last_used = time.time()
        return {
            "ok": True,
            "input": str(src.resolve()),
            "output": str(out.resolve()),
            "model": self.key[0],
            "device": self.device,
            "compute_type": self.compute_type,
            "language": info.language,
            "language_probability": round(float(info.language_probability), 4),
            "duration": round(float(info.duration), 3),
            "segments": rows,
            "load_seconds": loaded.get("load_seconds", 0),
            "total_seconds": round(time.time() - started, 2),
        }

    def detect_language(self, req: dict) -> dict:
        loaded = self.load(req)
        started = time.time()
        src = Path(req["input"])
        if not src.exists():
            raise FileNotFoundError(f"input not found: {src}")
        from faster_whisper.audio import decode_audio

        audio = decode_audio(str(src), sampling_rate=16000)
        language, probability, all_probs = self.model.detect_language(audio=audio)
        self.last_used = time.time()
        return {
            "ok": True,
            "language": language,
            "language_probability": round(float(probability), 4),
            "top_languages": [
                {"language": code, "probability": round(float(prob), 4)}
                for code, prob in (all_probs or [])[:3]
            ],
            "duration": round(len(audio) / 16000, 3),
            "model": self.key[0],
            "device": self.device,
            "compute_type": self.compute_type,
            "load_seconds": loaded.get("load_seconds", 0),
            "total_seconds": round(time.time() - started, 2),
        }


def respond(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", default=os.environ.get("VOXSUB_ASR_MODEL_DIR"))
    args = parser.parse_args()
    session = Session()
    respond({"type": "ready", "pid": os.getpid(), "model_dir": args.model_dir})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            respond({"type": "error", "id": None, "error": f"invalid json: {exc}"})
            continue
        command = req.get("type")
        request_id = req.get("id")
        try:
            if command == "load":
                data = session.load(req)
                respond({"type": "loaded", "id": request_id, **data})
            elif command == "transcribe":
                data = session.transcribe(req)
                respond({"type": "result", "id": request_id, **data})
            elif command == "detect_language":
                data = session.detect_language(req)
                respond({"type": "language", "id": request_id, **data})
            elif command == "unload":
                data = session.unload()
                respond({"type": "unloaded", "id": request_id, **data})
            elif command == "status":
                respond({"type": "status", "id": request_id, **session.status()})
            elif command == "shutdown":
                respond({"type": "bye", "id": request_id, **session.status()})
                break
            else:
                respond({"type": "error", "id": request_id, "error": f"unknown command: {command}"})
        except Exception as exc:  # keep the daemon alive after a bad request
            respond({"type": "error", "id": request_id, "error": str(exc)})
    session.unload()
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())
