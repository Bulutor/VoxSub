#!/usr/bin/env python3
"""Create Excel rating workbooks from the anonymized CSV sheets."""

from __future__ import annotations

import csv
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parent
BLIND = ROOT / "blind"

HEADER_FILL = PatternFill("solid", fgColor="1F2937")
HEADER_FONT = Font(color="FFFFFF", bold=True, size=11)
TITLE_FONT = Font(bold=True, size=14)
WRAP = Alignment(wrap_text=True, vertical="top")
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
THIN = Side(style="thin", color="D1D5DB")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


def read_rows(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def add_instructions(wb: Workbook, title: str, target: str, count: int, has_reference: bool) -> None:
    ws = wb.create_sheet("说明")
    ws.column_dimensions["A"].width = 100
    lines = [
        (title, TITLE_FONT),
        ("", None),
        ("评分方法", Font(bold=True, size=12)),
        ("1. 每行是同一个源句的 4 个匿名候选（A/B/C/D），模型名已隐藏。", None),
        ("2. 先通读源句；目标语言评审只看译文是否准确、自然、符合口语。", None),
        ("3. 在 rank_A / rank_B / rank_C / rank_D 填 1–4，1 最好、4 最差，每个数字只能用一次。", None),
        ("4. best / worst 可填 A–D；notes 记录漏译、加戏、人名/数字错误、语气不自然。", None),
        ("5. 不要打开 key.json，评完再对照模型名。", None),
        ("", None),
        ("本表范围", Font(bold=True, size=12)),
        (f"目标语言：{target}", None),
        (f"行数：{count}", None),
        (f"参考译文：{'已提供（仅辅助判断，评分以译文质量为准）' if has_reference else '故意隐藏（避免锚定；请直接看源句）'}", None),
        ("", None),
        ("提醒", Font(bold=True, size=12)),
        ("自动 chrF-like 只能测字符重叠，不能替代你的语感判断。", None),
        ("遇到 4 个都不好，也要排出相对最好/最差，并在 notes 说明。", None),
    ]
    for i, (text, font) in enumerate(lines, 1):
        c = ws.cell(row=i, column=1, value=text)
        c.alignment = Alignment(wrap_text=True, vertical="top")
        if font:
            c.font = font
    ws.sheet_view.showGridLines = False


def build(src_name: str, out_name: str, target: str, keep_reference: bool) -> None:
    rows = read_rows(BLIND / src_name)
    wb = Workbook()
    ws = wb.active
    ws.title = "评分"

    columns = ["cue_id", "pair", "split", "source"]
    if keep_reference:
        columns.append("reference")
    columns += ["A", "B", "C", "D", "best", "worst", "rank_A", "rank_B", "rank_C", "rank_D", "notes"]

    ws.append(columns)
    for c in range(1, len(columns) + 1):
        cell = ws.cell(row=1, column=c)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = CENTER
        cell.border = BORDER

    for row in rows:
        vals = [row.get(c, "") for c in columns]
        ws.append(vals)

    widths = {
        "cue_id": 14, "pair": 9, "split": 6, "source": 46, "reference": 46,
        "A": 58, "B": 58, "C": 58, "D": 58, "best": 8, "worst": 8,
        "rank_A": 8, "rank_B": 8, "rank_C": 8, "rank_D": 8, "notes": 28,
    }
    for idx, name in enumerate(columns, 1):
        ws.column_dimensions[get_column_letter(idx)].width = widths.get(name, 14)
        for r in range(2, ws.max_row + 1):
            ws.cell(row=r, column=idx).alignment = WRAP if name in ("source", "reference", "A", "B", "C", "D", "notes") else CENTER
            ws.cell(row=r, column=idx).border = BORDER
    ws.row_dimensions[1].height = 28
    for r in range(2, ws.max_row + 1):
        ws.row_dimensions[r].height = 92
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions

    # Dropdowns / numeric validation.
    for name in ("best", "worst"):
        col = get_column_letter(columns.index(name) + 1)
        dv = DataValidation(type="list", formula1='"A,B,C,D"', allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{col}2:{col}{ws.max_row}")
    for name in ("rank_A", "rank_B", "rank_C", "rank_D"):
        col = get_column_letter(columns.index(name) + 1)
        dv = DataValidation(type="whole", operator="between", formula1="1", formula2="4", allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{col}2:{col}{ws.max_row}")

    add_instructions(wb, f"VoxSub 盲评表：{target}", target, len(rows), keep_reference)
    wb.save(BLIND / out_name)
    print(f"wrote {out_name}: {len(rows)} rows, columns={len(columns)}")


def main() -> None:
    BLIND.mkdir(exist_ok=True)
    build("rating_th.csv", "rating_th.xlsx", "泰语（Thai）", keep_reference=False)
    build("rating_zh.csv", "rating_zh.xlsx", "中文（Simplified Chinese）", keep_reference=True)
    build("rating_ja_ko.csv", "rating_ja_ko.xlsx", "日语/韩语（Japanese/Korean）", keep_reference=True)


if __name__ == "__main__":
    main()
