#!/usr/bin/env python3
"""Fill Thai / Japanese-Korean rating sheets with a reference-based proxy.

This is NOT native human review. Ranks are derived from chrF-like scores
against the human reference, then written into the CSV/XLSX sheets.
rating_zh.xlsx is intentionally left untouched for the user.
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from score_outputs import f_score, script_ratio  # noqa: E402

BLIND = ROOT / "blind"
RUNS = ROOT / "runs"
CORPUS = ROOT / "corpus" / "blindtest.jsonl"


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]


def load_outputs() -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for f in RUNS.glob("*.jsonl"):
        profile = f.stem
        for rec in read_jsonl(f):
            out.setdefault(rec["id"], {})[profile] = rec.get("output", "")
    return out


def rank_row(row: dict, key: dict, outputs: dict, corpus: dict) -> dict:
    cue = corpus[row["cue_id"]]
    reference = cue["reference"]
    target = cue["target_lang"]
    scored = []
    for label in "ABCD":
        model = key[row["cue_id"]][label]
        text = outputs.get(row["cue_id"], {}).get(model, "")
        if not text.strip():
            score, script = -1.0, 0.0
        else:
            score = f_score(text, reference)
            script = script_ratio(text, target)
        scored.append((label, score, script, text))
    # Sort: score desc, target-script ratio desc, label for deterministic ties.
    ranked = sorted(scored, key=lambda x: (-x[1], -x[2], x[0]))
    result = {}
    for rank, (label, score, script, text) in enumerate(ranked, 1):
        result[f"rank_{label}"] = rank
        result[label] = text if text.strip() else "[空输出]"
    result["best"] = ranked[0][0]
    result["worst"] = ranked[-1][0]
    # Keep the row's source/reference and add a transparent proxy note.
    result["notes"] = f"auto proxy chrF-like; best={ranked[0][1]:.3f}"
    return result


def update_csv(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def update_xlsx(path: Path, rows: list[dict]) -> None:
    wb = load_workbook(path)
    ws = wb["评分"]
    headers = [c.value for c in ws[1]]
    col = {h: i + 1 for i, h in enumerate(headers)}
    by_id = {r["cue_id"]: r for r in rows}
    for row in ws.iter_rows(min_row=2):
        cue_id = row[col["cue_id"] - 1].value
        data = by_id.get(cue_id)
        if not data:
            continue
        for field in ("best", "worst", "rank_A", "rank_B", "rank_C", "rank_D", "notes"):
            if field in col:
                row[col[field] - 1].value = data.get(field, "")
    wb.save(path)


def main() -> None:
    corpus = {r["id"]: r for r in read_jsonl(CORPUS)}
    key = json.loads((BLIND / "key.json").read_text(encoding="utf-8"))
    outputs = load_outputs()

    for name in ("rating_th.csv", "rating_ja_ko.csv"):
        path = BLIND / name
        with path.open(encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.DictReader(fh))
        for row in rows:
            row.update(rank_row(row, key, outputs, corpus))
        update_csv(path, rows)
        update_xlsx(BLIND / name.replace(".csv", ".xlsx"), rows)
        print(f"filled {name}: {len(rows)} rows")

    print("left untouched: rating_zh.csv / rating_zh.xlsx (human review)")


if __name__ == "__main__":
    main()
