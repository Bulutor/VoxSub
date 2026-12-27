#!/usr/bin/env python3
"""VoxSub faster-whisper worker: media file -> language ID + SRT/JSON.

The media is decoded by PyAV inside faster-whisper, so FFmpeg CLI is not
required for this step. The desktop app may still extract audio explicitly
for caching later.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

# China-friendly defaults; callers can override either variable.
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import av  # noqa: E402

# PyAV 19 removed the metadata_errors argument still used by faster-whisper 1.2.1.
# Keep the decoder behavior and drop only that keyword.
_av_open = av.open
def _av_open_compat(*args, **kwargs):
    kwargs.pop("metadata_errors", None)
    return _av_open(*args, **kwargs)
av.open = _av_open_compat


_DLL_DIR_HANDLES = []


def _configure_cuda_dlls() -> None:
    """Make pip-installed NVIDIA CUDA DLLs visible to CTranslate2 on Windows.

    The portable Python bundles ctranslate2's CUDA build, but not the CUDA
    runtime itself. Installing nvidia-cublas-cu12 / nvidia-cudnn-cu12 puts the
    DLLs under site-packages/nvidia/<package>/bin; the Windows loader does not
    search there by default.
    """
    if os.name != "nt":
        return
    candidates = []
    try:
        import site

        for root in site.getsitepackages():
            candidates.append(Path(root) / "nvidia")
    except Exception:
        pass
    candidates.append(Path(sys.prefix) / "Lib" / "site-packages" / "nvidia")
    seen = set()
    for root in candidates:
        if not root.is_dir():
            continue
        for pkg in root.iterdir():
            if not pkg.is_dir():
                continue
            for sub in ("bin", "lib"):
                dll_dir = pkg / sub
                if not dll_dir.is_dir():
                    continue
                key = str(dll_dir).lower()
                if key in seen:
                    continue
                seen.add(key)
                try:
                    # Keep the returned handle alive for the whole process.
                    # Dropping it closes the directory immediately, which makes
                    # CUDA DLL discovery unreliable for CTranslate2.
                    _DLL_DIR_HANDLES.append(os.add_dll_directory(str(dll_dir)))
                except OSError:
                    continue
                os.environ["PATH"] = str(dll_dir) + os.pathsep + os.environ.get("PATH", "")


_configure_cuda_dlls()

from faster_whisper import WhisperModel  # noqa: E402


def ts(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def build_model(args):
    threads = args.cpu_threads or min(8, os.cpu_count() or 4)
    attempts = [(args.device, args.compute_type)]
    if args.device == "auto":
        attempts = [("cuda", "float16"), ("cpu", "int8")]
    errors = []
    for device, compute_type in attempts:
        try:
            model = WhisperModel(
                args.model,
                device=device,
                compute_type=compute_type,
                download_root=args.model_dir,
                cpu_threads=threads,
                num_workers=1,
            )
            return model, device, compute_type
        except Exception as exc:
            errors.append(f"{device}/{compute_type}: {exc}")
            if args.device != "auto":
                break
    raise RuntimeError("could not load faster-whisper model: " + " | ".join(errors))


def build_row(seg, row_id: int, word_timestamps: bool = True) -> dict:
    """One ASR row; word times are kept in seconds for the Node adapter."""
    row = {
        "id": row_id,
        "start": round(float(seg.start), 3),
        "end": round(float(seg.end), 3),
        "text": str(seg.text or "").strip(),
        "avg_logprob": round(float(seg.avg_logprob), 4),
        "no_speech_prob": round(float(seg.no_speech_prob), 4),
        "compression_ratio": round(float(seg.compression_ratio), 4),
    }
    words = getattr(seg, "words", None) if word_timestamps else None
    if words:
        row["words"] = [
            {"start": round(float(w.start), 3), "end": round(float(w.end), 3), "word": w.word}
            for w in words
        ]
    return row


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input")
    ap.add_argument("--output")
    ap.add_argument("--model", default=os.environ.get("VOXSUB_ASR_MODEL", "small"))
    ap.add_argument("--model-dir", default=os.environ.get("VOXSUB_ASR_MODEL_DIR", os.path.join("models", "faster-whisper")))
    ap.add_argument("--device", default=os.environ.get("VOXSUB_ASR_DEVICE", "cpu"), choices=["cpu", "cuda", "auto"])
    ap.add_argument("--compute-type", default=os.environ.get("VOXSUB_ASR_COMPUTE", "int8"))
    ap.add_argument("--language", default="auto")
    ap.add_argument("--beam-size", type=int, default=5)
    ap.add_argument("--cpu-threads", type=int, default=0)
    ap.add_argument("--vad", action="store_true", default=True)
    ap.add_argument("--no-vad", dest="vad", action="store_false")
    ap.add_argument("--word-timestamps", action="store_true", default=True)
    ap.add_argument("--no-word-timestamps", dest="word_timestamps", action="store_false")
    ap.add_argument("--download-only", action="store_true")
    ap.add_argument("--vad-scan", action="store_true")
    ap.add_argument("--vad-min-silence-ms", type=int, default=500)
    ap.add_argument("--vad-speech-pad-ms", type=int, default=400)
    ap.add_argument("--vad-threshold", type=float, default=0.5)
    args = ap.parse_args()

    src = Path(args.input) if args.input else None
    if not args.download_only:
        if not src or not src.exists():
            print(json.dumps({"ok": False, "error": f"input not found: {src}"}), file=sys.stderr)
            return 2
    out = Path(args.output) if args.output else (src.with_suffix(".srt") if src else None)
    if out is not None:
        out.parent.mkdir(parents=True, exist_ok=True)
    started = time.time()

    try:
        if args.vad_scan:
            if out is None:
                raise RuntimeError("--vad-scan requires --output")
            from faster_whisper.audio import decode_audio
            from faster_whisper.vad import VadOptions, get_speech_timestamps

            audio = decode_audio(str(src), sampling_rate=16000)
            duration_ms = int(round(len(audio) * 1000 / 16000))
            vad_options = VadOptions(
                threshold=args.vad_threshold,
                min_silence_duration_ms=args.vad_min_silence_ms,
                speech_pad_ms=args.vad_speech_pad_ms,
            )
            chunks = get_speech_timestamps(audio, vad_options)
            speech = []
            for chunk in chunks:
                start_ms = int(round(int(chunk["start"]) * 1000 / 16000))
                end_ms = int(round(int(chunk["end"]) * 1000 / 16000))
                if end_ms > start_ms:
                    speech.append({"startMs": start_ms, "endMs": end_ms})
            speech_ms = sum(item["endMs"] - item["startMs"] for item in speech)
            payload = {
                "ok": True,
                "durationMs": duration_ms,
                "speechMs": speech_ms,
                "speech": speech,
            }
            out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            print(json.dumps({
                "ok": True,
                "output": str(out.resolve()),
                "durationMs": duration_ms,
                "speechMs": speech_ms,
                "speechCount": len(speech),
            }, ensure_ascii=False))
            return 0
        if args.download_only:
            model = WhisperModel(
                args.model,
                device="cpu",
                compute_type="int8",
                download_root=args.model_dir,
                cpu_threads=args.cpu_threads or min(8, os.cpu_count() or 4),
                num_workers=1,
            )
            del model
            payload = {
                "ok": True,
                "download_only": True,
                "model": args.model,
                "model_dir": str(Path(args.model_dir).resolve()),
                "seconds": round(time.time() - started, 2),
            }
            print(json.dumps(payload, ensure_ascii=False))
            return 0
        model, device, compute_type = build_model(args)
        load_s = time.time() - started
        language = None if args.language == "auto" else args.language
        segments, info = model.transcribe(
            str(src),
            language=language,
            task="transcribe",
            beam_size=args.beam_size,
            vad_filter=args.vad,
            vad_parameters={"min_silence_duration_ms": 500},
            word_timestamps=args.word_timestamps,
            condition_on_previous_text=False,
        )
        rows = []
        for seg in segments:
            text = str(seg.text or "").strip()
            if not text:
                continue
            rows.append(build_row(seg, len(rows) + 1, args.word_timestamps))
        if not rows:
            raise RuntimeError("faster-whisper produced no timed segments")

        payload = {
            "ok": True,
            "input": str(src.resolve()),
            "output": str(out.resolve()),
            "model": args.model,
            "device": device,
            "compute_type": compute_type,
            "language": info.language,
            "language_probability": round(float(info.language_probability), 4),
            "duration": round(float(info.duration), 3),
            "segments": rows,
            "load_seconds": round(load_s, 2),
            "total_seconds": round(time.time() - started, 2),
        }

        if out.suffix.lower() == ".json":
            out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        else:
            blocks = []
            for r in rows:
                blocks.append(f"{r['id']}\n{ts(r['start'])} --> {ts(r['end'])}\n{r['text']}")
            out.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")

        print(json.dumps({k: payload[k] for k in (
            "ok", "input", "output", "model", "device", "compute_type",
            "language", "language_probability", "duration", "segments", "load_seconds", "total_seconds",
        )}, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    raise SystemExit(main())
