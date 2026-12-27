#!/usr/bin/env python3
"""Qwen3-ASR-1.7B backend for VoxSub.

Qwen3-ASR supplies the Thai/multilingual text. Its optional forced aligner
does NOT support Thai, so subtitle timing comes from faster-whisper segments
(run first on the GPU, then released before Qwen is loaded). The result is a
normal SRT plus a JSON summary on stdout.
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

# PyAV 19 removed the metadata_errors argument still used by faster-whisper 1.2.1.
try:
    import av

    _av_open = av.open

    def _av_open_compat(*args, **kwargs):
        kwargs.pop("metadata_errors", None)
        return _av_open(*args, **kwargs)

    av.open = _av_open_compat
except Exception:
    pass

LANG_NAMES = {
    "zh": "Chinese",
    "en": "English",
    "ja": "Japanese",
    "ko": "Korean",
    "th": "Thai",
    "yue": "Cantonese",
    "auto": None,
}


def fmt_time(seconds: float) -> str:
    ms = max(0, int(round(float(seconds) * 1000)))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def write_srt(rows: list[dict], output: Path) -> None:
    blocks = []
    for row in rows:
        text = str(row.get("text") or "").strip()
        if not text:
            continue
        start = max(0.0, float(row["start"]))
        end = max(start + 0.2, float(row["end"]))
        blocks.append(f"{len(blocks) + 1}\n{fmt_time(start)} --> {fmt_time(end)}\n{text}")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")


def extract_wav(input_path: str, work_dir: Path) -> Path:
    wav = work_dir / "audio16k.wav"
    ffmpeg = os.environ.get("FFMPEG_PATH") or "ffmpeg"
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-nostdin",
            "-y",
            "-i",
            str(input_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(wav),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    return wav


def whisper_segments(wav: Path, args):
    from faster_whisper import WhisperModel

    device = args.device
    compute_type = "float16" if device == "cuda" else "int8"
    try:
        model = WhisperModel(
            args.whisper_model,
            device=device,
            compute_type=compute_type,
            download_root=str(args.whisper_dir),
            cpu_threads=min(8, os.cpu_count() or 4),
            num_workers=1,
        )
    except Exception:
        if device != "cuda":
            raise
        device = "cpu"
        compute_type = "int8"
        model = WhisperModel(
            args.whisper_model,
            device=device,
            compute_type=compute_type,
            download_root=str(args.whisper_dir),
            cpu_threads=min(8, os.cpu_count() or 4),
            num_workers=1,
        )

    started = time.time()
    segments, info = model.transcribe(
        str(wav),
        language=None if args.language in (None, "", "auto") else args.language,
        task="transcribe",
        beam_size=5,
        vad_filter=False,
        word_timestamps=True,
        condition_on_previous_text=False,
    )
    rows = []
    for seg in segments:
        text = str(seg.text or "").strip()
        if not text:
            continue
        start = max(0.0, float(seg.start))
        end = max(start + 0.2, float(seg.end))
        row = {"start": start, "end": end, "text": text}
        words = [
            {"start": round(float(w.start), 3), "end": round(float(w.end), 3), "word": w.word}
            for w in (getattr(seg, "words", None) or [])
        ]
        if words:
            row["words"] = words
        rows.append(row)
    load_seconds = time.time() - started
    del model
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    return rows, info, load_seconds, device, compute_type


def qwen_text(rows: list[dict], audio, sr: int, args):
    import numpy as np
    import torch
    from qwen_asr import Qwen3ASRModel

    device = args.device
    if device == "cuda" and not torch.cuda.is_available():
        device = "cpu"
    dtype = torch.float16 if device == "cuda" else torch.float32
    device_map = "cuda:0" if device == "cuda" else "cpu"
    started = time.time()
    model = Qwen3ASRModel.from_pretrained(
        str(args.qwen_dir),
        dtype=dtype,
        device_map=device_map,
        max_inference_batch_size=max(1, args.qwen_batch),
        max_new_tokens=1024,
    )
    load_seconds = time.time() - started

    lang_name = LANG_NAMES.get(args.language or "auto")
    batch_size = max(1, args.qwen_batch)
    for start in range(0, len(rows), batch_size):
        batch = rows[start:start + batch_size]
        audios = []
        for row in batch:
            a = max(0, int(float(row["start"]) * sr))
            b = min(len(audio), int(float(row["end"]) * sr))
            if b <= a:
                b = min(len(audio), a + int(0.2 * sr))
            audios.append((np.ascontiguousarray(audio[a:b], dtype=np.float32), int(sr)))
        try:
            if lang_name:
                results = model.transcribe(audio=audios, language=[lang_name] * len(audios))
            else:
                results = model.transcribe(audio=audios)
        except Exception as exc:
            if "out of memory" not in str(exc).lower():
                raise
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass
            results = []
            for item in audios:
                if lang_name:
                    results.extend(model.transcribe(audio=[item], language=[lang_name]))
                else:
                    results.extend(model.transcribe(audio=[item]))
        for row, result in zip(batch, results):
            text = str(getattr(result, "text", "") or "").strip()
            if text:
                row["text"] = text

    del model
    gc.collect()
    try:
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    return load_seconds, device, dtype


def download_only(args) -> int:
    from huggingface_hub import snapshot_download

    if not os.environ.get("HF_HOME"):
        os.environ["HF_HOME"] = str(Path(args.qwen_dir).resolve().parent / "hf-cache")
    started = time.time()
    path = snapshot_download(
        repo_id=args.repo,
        local_dir=str(args.qwen_dir),
        max_workers=1,
    )
    print(json.dumps({
        "ok": True,
        "download_only": True,
        "repo": args.repo,
        "model_dir": str(Path(path).resolve()),
        "seconds": round(time.time() - started, 2),
    }, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--qwen-dir", required=True)
    parser.add_argument("--repo", default="Qwen/Qwen3-ASR-1.7B")
    parser.add_argument("--whisper-dir", required=True)
    parser.add_argument("--whisper-model", default="medium")
    parser.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    parser.add_argument("--language", default="auto")
    parser.add_argument("--qwen-batch", type=int, default=8)
    parser.add_argument("--work-dir", default=None)
    parser.add_argument("--download-only", action="store_true")
    args = parser.parse_args()

    if args.download_only:
        return download_only(args)
    if not args.input or not args.output:
        print(json.dumps({"ok": False, "error": "--input and --output are required"}), file=sys.stderr)
        return 2

    if args.device == "auto":
        try:
            import torch
            args.device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            args.device = "cpu"

    started = time.time()
    if args.work_dir:
        work_dir = Path(args.work_dir)
        work_dir.mkdir(parents=True, exist_ok=True)
    else:
        work_dir = Path(tempfile.mkdtemp(prefix="voxsub-qwen-"))
    try:
        wav = extract_wav(args.input, work_dir)
        rows, info, whisper_load, whisper_device, whisper_compute = whisper_segments(wav, args)
        if not rows:
            raise RuntimeError("faster-whisper produced no timed segments")

        import soundfile as sf
        audio, sr = sf.read(str(wav), dtype="float32", always_2d=False)
        if getattr(audio, "ndim", 1) > 1:
            audio = audio.mean(axis=1)

        qwen_load, qwen_device, _ = qwen_text(rows, audio, int(sr), args)
        write_srt(rows, Path(args.output))

        payload = {
            "ok": True,
            "backend": "qwen3-asr",
            "model": "Qwen3-ASR-1.7B",
            "device": qwen_device,
            "compute_type": "float16" if qwen_device == "cuda" else "float32",
            "language": getattr(info, "language", None) or args.language,
            "language_probability": round(float(getattr(info, "language_probability", 0) or 0), 4),
            "duration": round(float(getattr(info, "duration", 0) or 0), 3),
            "segments": [
                {
                    "id": i + 1,
                    "start": round(float(row["start"]), 3),
                    "end": round(float(row["end"]), 3),
                    "text": row["text"],
                    "words": row.get("words", []),
                }
                for i, row in enumerate(rows)
            ],
            "whisper_model": args.whisper_model,
            "whisper_device": whisper_device,
            "whisper_compute_type": whisper_compute,
            "load_seconds": round(whisper_load + qwen_load, 2),
            "whisper_load_seconds": round(whisper_load, 2),
            "qwen_load_seconds": round(qwen_load, 2),
            "total_seconds": round(time.time() - started, 2),
        }
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1
    finally:
        try:
            for item in work_dir.glob("*"):
                item.unlink(missing_ok=True)
            work_dir.rmdir()
        except Exception:
            pass


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())
