#!/usr/bin/env python3
"""Reference-based engineering metrics for the blind test.

This computes a character-n-gram F-score (chrF-like), not official chrF.
Human ranking remains the primary quality signal.
"""

from __future__ import annotations

import csv
import json
import math
import re
import statistics
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CORPUS = ROOT / "corpus" / "blindtest.jsonl"
RUNS = ROOT / "runs"
REPORT = ROOT / "report"

PROFILES = ["qwen3.5-4b", "gemma3-4b", "hy-mt-7b", "translategemma-4b"]

SCRIPT = {
    "th": re.compile(r"[\u0e00-\u0e7f]"),
    "ja": re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]"),
    "ko": re.compile(r"[\uac00-\ud7af]"),
    "zh": re.compile(r"[\u4e00-\u9fff]"),
    "en": re.compile(r"[A-Za-z]"),
}


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    return re.sub(r"\s+", "", text)


def ngrams(text: str, n: int) -> Counter:
    return Counter(text[i : i + n] for i in range(max(0, len(text) - n + 1)))


def f_score(hyp: str, ref: str, max_n: int = 6, beta: float = 2.0) -> float:
    h, r = norm(hyp), norm(ref)
    if not h or not r:
        return 0.0
    scores = []
    for n in range(1, max_n + 1):
        hc, rc = ngrams(h, n), ngrams(r, n)
        overlap = sum((hc & rc).values())
        hp = overlap / max(1, sum(hc.values()))
        rp = overlap / max(1, sum(rc.values()))
        if hp + rp == 0:
            scores.append(0.0)
        else:
            scores.append((1 + beta * beta) * hp * rp / (beta * beta * hp + rp))
    return sum(scores) / len(scores)


def script_ratio(text: str, lang: str) -> float:
    chars = [c for c in (text or "") if c.isalpha()]
    if not chars:
        return 0.0
    return sum(1 for c in chars if SCRIPT[lang].search(c)) / len(chars)


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]


def main() -> None:
    REPORT.mkdir(exist_ok=True)
    cues = {c["id"]: c for c in read_jsonl(CORPUS)}
    rows: list[dict] = []
    for profile in PROFILES:
        for rec in read_jsonl(RUNS / f"{profile}.jsonl"):
            cue = cues.get(rec["id"])
            if not cue:
                continue
            ref = cue.get("reference", "")
            f = f_score(rec.get("output", ""), ref)
            rows.append({
                "profile": profile,
                "id": rec["id"],
                "pair": cue["pair"],
                "split": cue["split"],
                "target_lang": cue["target_lang"],
                "source": cue["source"],
                "reference": ref,
                "output": rec.get("output", ""),
                "chrf_like": round(f, 4),
                "length_ratio": round(len(rec.get("output", "")) / max(1, len(cue["source"])), 3),
                "script_ratio": round(script_ratio(rec.get("output", ""), cue["target_lang"]), 3),
                "empty": not bool(rec.get("output", "").strip()),
                "identical": norm(rec.get("output", "")) == norm(cue["source"]),
                "error": rec.get("error", ""),
                "json_ok": rec.get("json_ok"),
                "latency_ms": rec.get("latency_ms", 0),
            })

    with (REPORT / "scores.csv").open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else [])
        if rows:
            w.writeheader()
            w.writerows(rows)

    by_profile: dict[str, dict] = {}
    by_pair: dict[str, dict] = defaultdict(dict)
    for profile in PROFILES:
        prows = [r for r in rows if r["profile"] == profile]
        if not prows:
            continue
        valid = [r for r in prows if r["reference"] and not r["error"]]
        by_profile[profile] = {
            "n": len(prows),
            "scored": len(valid),
            "chrf_like_mean": round(statistics.mean([r["chrf_like"] for r in valid]), 4) if valid else None,
            "chrf_like_median": round(statistics.median([r["chrf_like"] for r in valid]), 4) if valid else None,
            "empty": sum(1 for r in prows if r["empty"]),
            "errors": sum(1 for r in prows if r["error"]),
            "identical": sum(1 for r in prows if r["identical"]),
            "script_bad": sum(1 for r in valid if r["script_ratio"] < 0.2),
            "json_fail": sum(1 for r in prows if r["json_ok"] is False),
            "p50_ms": int(statistics.median([r["latency_ms"] for r in prows])) if prows else None,
            "mean_length_ratio": round(statistics.mean([r["length_ratio"] for r in valid]), 3) if valid else None,
        }
        for pair in sorted({r["pair"] for r in prows}):
            pr = [r for r in prows if r["pair"] == pair and r["reference"] and not r["error"]]
            if pr:
                by_pair[pair][profile] = {
                    "n": len(pr),
                    "chrf_like": round(statistics.mean([r["chrf_like"] for r in pr]), 4),
                    "script_bad": sum(1 for r in pr if r["script_ratio"] < 0.2),
                }

    # Pairwise wins by chrF-like score, ties included.
    wins = {p: {"win": 0, "tie": 0, "loss": 0} for p in PROFILES}
    by_id: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        if r["reference"] and not r["error"]:
            by_id[r["id"]].append(r)
    for vals in by_id.values():
        if len(vals) < 2:
            continue
        best = max(r["chrf_like"] for r in vals)
        for r in vals:
            if r["chrf_like"] == best:
                wins[r["profile"]]["win"] += 1 if sum(1 for x in vals if x["chrf_like"] == best) == 1 else 0
                wins[r["profile"]]["tie"] += 1 if sum(1 for x in vals if x["chrf_like"] == best) > 1 else 0

    result = {"by_profile": by_profile, "by_pair": by_pair, "pairwise": wins}
    (REPORT / "scores.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    # Markdown report
    lines = [
        "# VoxSub blind test: engineering metrics",
        "",
        "> `chrf_like` is a character n-gram F-score (n=1..6, beta=2), not official chrF.",
        "> It is a sanity check; human ranking is the primary quality signal.",
        "",
        "## Overall",
        "",
        "| model | scored | chrF-like mean | empty | errors | script bad | JSON fail | p50 ms |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for p, s in by_profile.items():
        lines.append(f"| {p} | {s['scored']} | {s['chrf_like_mean']} | {s['empty']} | {s['errors']} | {s['script_bad']} | {s['json_fail']} | {s['p50_ms']} |")

    lines += ["", "## By pair", "", "| pair | " + " | ".join(PROFILES) + " |", "|---|" + "---:|" * len(PROFILES)]
    for pair in sorted(by_pair):
        cells = []
        for p in PROFILES:
            v = by_pair[pair].get(p)
            cells.append(f"{v['chrf_like']} ({v['n']})" if v else "-")
        lines.append(f"| {pair} | " + " | ".join(cells) + " |")

    lines += [
        "",
        "## Pairwise chrF-like wins",
        "",
        "| model | wins | ties |",
        "|---|---:|---:|",
    ]
    for p, s in wins.items():
        lines.append(f"| {p} | {s['win']} | {s['tie']} |")
    lines += [
        "",
        "## Notes",
        "",
        "- This ranking is automatic and reference-based; it can reward literal overlap and miss naturalness.",
        "- Thai/Japanese/Korean require native review; use `blind/rating_th.csv` and `blind/rating_zh.csv`.",
        "- `script_bad` counts outputs whose target-script ratio is below 0.2, a strong sign of wrong-language leakage.",
        "- JSON fail only applies to qwen3.5/gemma3 batch profiles; specialized models use plain text.",
        "",
    ]
    (REPORT / "report.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
