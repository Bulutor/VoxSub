#!/usr/bin/env python3
"""Build the 100-cue blind-test corpus.

A half (50): TED2020 human subtitles, sampled by direction.
B half (50): the user's 50 zh-th pairs, split 25 per direction.

The output is JSONL with one cue per line. No network access is performed.
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw" / "ted2020_cn"
CORPUS = ROOT / "corpus"
USER_JSONL = CORPUS / "user_zh_th.jsonl"

# Line i of (source_file, target_file) is one aligned TED2020 subtitle segment.
TED_FILES = {
    ("zh", "th"): ("TED2020.th-zh_cn.zh_cn", "TED2020.th-zh_cn.th"),
    ("th", "zh"): ("TED2020.th-zh_cn.th", "TED2020.th-zh_cn.zh_cn"),
    ("zh", "ja"): ("TED2020.ja-zh_cn.zh_cn", "TED2020.ja-zh_cn.ja"),
    ("ja", "zh"): ("TED2020.ja-zh_cn.ja", "TED2020.ja-zh_cn.zh_cn"),
    ("zh", "ko"): ("TED2020.ko-zh_cn.zh_cn", "TED2020.ko-zh_cn.ko"),
    ("ko", "zh"): ("TED2020.ko-zh_cn.ko", "TED2020.ko-zh_cn.zh_cn"),
    ("en", "zh"): ("TED2020.en-zh_cn.en", "TED2020.en-zh_cn.zh_cn"),
}

# 12 + 12 + 8 + 7 + 3 + 3 + 5 = 50
A_COUNTS = {
    ("zh", "th"): 12,
    ("th", "zh"): 12,
    ("zh", "ja"): 8,
    ("ja", "zh"): 7,
    ("zh", "ko"): 3,
    ("ko", "zh"): 3,
    ("en", "zh"): 5,
}

LANG_NAMES = {
    "zh": "Chinese (Simplified)",
    "th": "Thai",
    "ja": "Japanese",
    "ko": "Korean",
    "en": "English",
}

THAI = re.compile(r"[\u0e00-\u0e7f]")
HANGUL = re.compile(r"[\uac00-\ud7af]")
KANA = re.compile(r"[\u3040-\u30ff]")
HAN = re.compile(r"[\u4e00-\u9fff]")
LATIN = re.compile(r"[A-Za-z]")
URL = re.compile(r"(https?://|www\.)", re.I)
ONLY_PUNCT = re.compile(r"^[\s\W_]+$", re.U)


def script_ok(text: str, lang: str) -> bool:
    if lang == "th":
        return bool(THAI.search(text))
    if lang == "ko":
        return bool(HANGUL.search(text))
    if lang == "ja":
        return bool(KANA.search(text))
    if lang == "zh":
        return bool(HAN.search(text))
    if lang == "en":
        return bool(LATIN.search(text)) and not (THAI.search(text) or HANGUL.search(text) or KANA.search(text))
    return True


def clean(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("\u200b", "")).strip()


def valid_pair(src: str, ref: str, src_lang: str, tgt_lang: str) -> bool:
    if not src or not ref or src == ref:
        return False
    if len(src) < 8 or len(ref) < 3 or len(src) > 220 or len(ref) > 320:
        return False
    if URL.search(src) or URL.search(ref):
        return False
    if ONLY_PUNCT.match(src) or ONLY_PUNCT.match(ref):
        return False
    if not script_ok(src, src_lang) or not script_ok(ref, tgt_lang):
        return False
    ratio = len(ref) / max(1, len(src))
    if ratio < 0.18 or ratio > 4.5:
        return False
    return True


def evenly_pick(items: list[dict], n: int, seed: int) -> list[dict]:
    """Pick n items spanning the length distribution, without replacement."""
    if len(items) < n:
        raise SystemExit(f"not enough candidates: need {n}, have {len(items)}")
    ordered = sorted(items, key=lambda x: len(x["source"]))
    rng = random.Random(seed)
    # Split into n buckets and take one random item from each bucket.
    picked: list[dict] = []
    for i in range(n):
        lo = i * len(ordered) // n
        hi = (i + 1) * len(ordered) // n
        bucket = ordered[lo:hi]
        if not bucket:
            bucket = ordered
        picked.append(rng.choice(bucket))
    return picked


def read_lines(path: Path) -> list[str]:
    if not path.exists():
        raise SystemExit(f"missing TED2020 file: {path}")
    with path.open(encoding="utf-8", errors="replace") as fh:
        return [clean(line) for line in fh]


def build_ted(seed: int) -> list[dict]:
    cache: dict[str, list[str]] = {}
    used: set[tuple[frozenset[str], int]] = set()
    out: list[dict] = []
    for pair, n in A_COUNTS.items():
        src_lang, tgt_lang = pair
        if pair not in TED_FILES:
            raise SystemExit(f"no TED file mapping for {pair}")
        src_file, tgt_file = TED_FILES[pair]
        if src_file not in cache:
            cache[src_file] = read_lines(RAW / src_file)
        if tgt_file not in cache:
            cache[tgt_file] = read_lines(RAW / tgt_file)
        src_lines, tgt_lines = cache[src_file], cache[tgt_file]
        if len(src_lines) != len(tgt_lines):
            raise SystemExit(f"unaligned TED files: {src_file} {len(src_lines)} vs {len(tgt_lines)}")
        cands = []
        file_key = frozenset((src_file, tgt_file))
        for idx, (src, ref) in enumerate(zip(src_lines, tgt_lines)):
            key = (file_key, idx)
            if key in used:
                continue
            if valid_pair(src, ref, src_lang, tgt_lang):
                cands.append({"index": idx, "source": src, "reference": ref})
        picked = evenly_pick(cands, n, seed + len(out))
        for item in picked:
            used.add((file_key, item["index"]))
            out.append({
                "id": f"A-{src_lang}-{tgt_lang}-{len([x for x in out if x['pair'] == f'{src_lang}-{tgt_lang}']) + 1:03d}",
                "split": "A",
                "dataset": "TED2020",
                "pair": f"{src_lang}-{tgt_lang}",
                "source_lang": src_lang,
                "target_lang": tgt_lang,
                "source": item["source"],
                "reference": item["reference"],
                "source_len": len(item["source"]),
                "reference_len": len(item["reference"]),
                "meta": {"ted_index": item["index"], "src_file": src_file, "tgt_file": tgt_file},
            })
    return out


def read_user_pairs() -> list[dict]:
    if not USER_JSONL.exists():
        raise SystemExit(f"missing user corpus: {USER_JSONL}")
    pairs = []
    with USER_JSONL.open(encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                pairs.append(json.loads(line))
    if len(pairs) < 50:
        raise SystemExit(f"need 50 user pairs, got {len(pairs)}")
    return pairs[:50]


def build_user(seed: int) -> list[dict]:
    pairs = read_user_pairs()
    # Sort by combined length and alternate directions, giving 25 each.
    ordered = sorted(pairs, key=lambda x: max(len(x["zh"]), len(x["th"])))
    rng = random.Random(seed)
    rng.shuffle(ordered)  # break ties / topic order
    ordered = sorted(ordered, key=lambda x: max(len(x["zh"]), len(x["th"])))
    out: list[dict] = []
    for i, pair in enumerate(ordered):
        direction = "zh-th" if i % 2 == 0 else "th-zh"
        if direction == "zh-th":
            src, ref, sl, tl = pair["zh"], pair["th"], "zh", "th"
        else:
            src, ref, sl, tl = pair["th"], pair["zh"], "th", "zh"
        out.append({
            "id": f"B-{direction}-{i // 2 + 1:03d}",
            "split": "B",
            "dataset": "user-zh-th-50",
            "pair": direction,
            "source_lang": sl,
            "target_lang": tl,
            "source": src,
            "reference": ref,
            "source_len": len(src),
            "reference_len": len(ref),
            "meta": {"user_group": pair["id"]},
        })
    counts = Counter(x["pair"] for x in out)
    if counts != {"zh-th": 25, "th-zh": 25}:
        raise SystemExit(f"user split is not 25/25: {counts}")
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=20261107)
    ap.add_argument("--out", type=Path, default=CORPUS / "blindtest.jsonl")
    args = ap.parse_args()

    CORPUS.mkdir(parents=True, exist_ok=True)
    a = build_ted(args.seed)
    b = build_user(args.seed)
    cues = a + b
    if len(cues) != 100:
        raise SystemExit(f"expected 100 cues, got {len(cues)}")

    with args.out.open("w", encoding="utf-8") as fh:
        for cue in cues:
            fh.write(json.dumps(cue, ensure_ascii=False) + "\n")

    with (CORPUS / "blindtest.csv").open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["id", "split", "dataset", "pair", "source_lang", "target_lang", "source", "reference", "source_len", "reference_len"])
        for c in cues:
            w.writerow([c["id"], c["split"], c["dataset"], c["pair"], c["source_lang"], c["target_lang"], c["source"], c["reference"], c["source_len"], c["reference_len"]])

    summary = {
        "seed": args.seed,
        "total": len(cues),
        "split_counts": dict(Counter(c["split"] for c in cues)),
        "pair_counts": dict(Counter(c["pair"] for c in cues)),
        "dataset_counts": dict(Counter(c["dataset"] for c in cues)),
        "source_files": sorted({v for pair in TED_FILES.values() for v in pair}),
    }
    (CORPUS / "manifest.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
