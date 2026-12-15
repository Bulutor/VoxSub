#!/usr/bin/env python3
"""Fill the 10 remaining Chinese-target rows; do not touch user-filled rows."""

import csv
import json
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent
BLIND = ROOT / "blind"

# Ranks are 1 (best) .. 4 (worst). Notes take precedence over rank for ties.
JUDGEMENTS = {
    "A-ja-zh-001": {
        "ranks": {"A": 4, "B": 1, "C": 2, "D": 3},
        "best": "B",
        "worst": "A",
        "notes": "B/C 同文，并列优先；为满足唯一排名 B=1/C=2。A 省略主语，D 把练习说成训练。",
    },
    "A-ja-zh-002": {
        "ranks": {"A": 4, "B": 2, "C": 3, "D": 1},
        "best": "D",
        "worst": "A",
        "notes": "B/D 近似；D 最贴合参考的“到底…还是…”。C 的固态/液态可接受但更术语化。",
    },
    "A-ja-zh-003": {
        "ranks": {"A": 1, "B": 2, "C": 3, "D": 4},
        "best": "A",
        "worst": "D",
        "notes": "A 最自然；C 的“实际应用”略有偏移；D“实用性的形式”偏生硬。",
    },
    "A-ja-zh-004": {
        "ranks": {"A": 3, "B": 1, "C": 4, "D": 2},
        "best": "B",
        "worst": "C",
        "notes": "B 准确；D 自然但加了“改善关系”；A 保留未完成语气；C“至少”加戏。",
    },
    "A-ja-zh-005": {
        "ranks": {"A": 4, "B": 1, "C": 3, "D": 2},
        "best": "B",
        "worst": "A",
        "notes": "B 准确；D 自然；A 把“合理”误成“可以理解/不切实际”；C 句法别扭。",
    },
    "A-ja-zh-006": {
        "ranks": {"A": 2, "B": 4, "C": 3, "D": 1},
        "best": "D",
        "worst": "B",
        "notes": "D 最完整；B 把“几个月”误成“数周”；A 时间漂移；C 标点和衔接不自然。",
    },
    "A-ja-zh-007": {
        "ranks": {"A": 1, "B": 4, "C": 2, "D": 3},
        "best": "A",
        "worst": "B",
        "notes": "B 含模型元文本污染，直接排 4；A 最接近（鳕鱼/100–150 万吨），C“人造鱼”误译，D 鱼种错误。",
    },
    "A-ko-zh-001": {
        "ranks": {"A": 4, "B": 1, "C": 2, "D": 3},
        "best": "B",
        "worst": "A",
        "notes": "B/C/D 同文；为唯一排名 B=1/C=2/D=3，A 的“所以”最弱。",
    },
    "A-ko-zh-002": {
        "ranks": {"A": 2, "B": 3, "C": 1, "D": 4},
        "best": "C",
        "worst": "D",
        "notes": "C 最稳；A 把“血液”误成造血干细胞且“安全”过强；B“猪肝髓”错误；D 含多余句和脂肪干细胞。",
    },
    "A-ko-zh-003": {
        "ranks": {"A": 2, "B": 1, "C": 3, "D": 4},
        "best": "B",
        "worst": "D",
        "notes": "B 的“逆向传递”最准确；A 说成传承；C 说成传承困难；D 含 prompt/JSON 污染。",
    },
}


def apply_xlsx() -> None:
    path = BLIND / "rating_zh.xlsx"
    wb = load_workbook(path)
    ws = wb["评分"]
    header = [c.value for c in ws[1]]
    col = {h: i + 1 for i, h in enumerate(header)}
    for row in ws.iter_rows(min_row=2):
        cue_id = row[col["cue_id"] - 1].value
        data = JUDGEMENTS.get(cue_id)
        if not data:
            continue
        for label, rank in data["ranks"].items():
            row[col[f"rank_{label}"] - 1].value = rank
        row[col["best"] - 1].value = data["best"]
        row[col["worst"] - 1].value = data["worst"]
        row[col["notes"] - 1].value = data["notes"]
    wb.save(path)


def apply_csv(name: str) -> None:
    path = BLIND / name
    with path.open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    for row in rows:
        data = JUDGEMENTS.get(row["cue_id"])
        if not data:
            continue
        for label, rank in data["ranks"].items():
            row[f"rank_{label}"] = rank
        row["best"] = data["best"]
        row["worst"] = data["worst"]
        row["notes"] = data["notes"]
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    apply_xlsx()
    for name in ("rating_zh.csv", "rating_all.csv"):
        apply_csv(name)
    print("filled 10 rows; rating_zh.xlsx left user rows untouched")


if __name__ == "__main__":
    main()
