#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""巡检建档：扫描 DSH 所有会话，按项目（工作目录）归组，每个项目写一份档案 markdown。

用法：python dossier.py [--out DIR]
输出：DIR/<项目名>.md + DIR/_index.md（默认 D:\\dsh-workspace\\session-steward\\dossiers）
只读会话；只写档案文件。
"""
from __future__ import annotations

import argparse
import collections
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import session_index as si  # noqa: E402

HERE = Path(__file__).resolve().parent
DEFAULT_OUT = HERE / "dossiers"


def safe_name(text: str) -> str:
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff._-]+", "_", text).strip("_") or "未命名项目"


def one_line(text: str, limit: int = 220) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def build(out_dir: Path) -> dict:
    rows = si.load_index()
    groups = collections.OrderedDict()
    for row in rows:
        key = str(row.get("cwd") or row.get("project") or "未分组")
        groups.setdefault(key, []).append(row)
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    index_lines = [f"# 项目档案总览", "", f"生成时间：{stamp}", ""]
    for cwd, items in groups.items():
        items.sort(key=lambda r: r.get("last_active_raw", 0), reverse=True)
        name = Path(cwd).name if cwd and cwd != "未分组" else "未分组"
        latest = items[0]
        lines = [
            f"# 项目档案：{name}",
            "",
            f"- 路径：`{cwd}`",
            f"- 会话数：{len(items)}",
            f"- 最近活跃：{latest.get('last_active', '')}",
            f"- 生成时间：{stamp}",
            "",
            "## 最近在做什么",
            "",
            f"最近会话「{latest.get('title', '')}」：",
            "",
            f"- 最近用户发言：{one_line(latest.get('last_user', ''))}",
            f"- 最近回复：{one_line(latest.get('last_assistant', ''))}",
            "",
            "## 会话清单",
            "",
            "| 最近活跃 | 标题 | 模型 | 规模 | 会话 id |",
            "| --- | --- | --- | --- | --- |",
        ]
        for row in items:
            lines.append(
                f"| {row.get('last_active', '')} | {one_line(row.get('title', '') or '(无标题)', 40)} | "
                f"{row.get('model', '') or '?'} | {row.get('turns', 0)}轮 | `{row.get('session_id', '')}` |"
            )
        lines += ["", "## 各会话最近一条回复", ""]
        for row in items:
            lines.append(f"- **{one_line(row.get('title', '') or '(无标题)', 30)}**：{one_line(row.get('last_assistant', ''), 160)}")
        lines.append("")
        target = out_dir / f"{safe_name(name)}.md"
        target.write_text("\n".join(lines), encoding="utf-8")
        index_lines.append(f"- **{name}**（{len(items)} 个会话，最近 {latest.get('last_active', '')}）— {one_line(latest.get('last_assistant', ''), 90)}")
    index_lines.append("")
    (out_dir / "_index.md").write_text("\n".join(index_lines), encoding="utf-8")
    return {"projects": len(groups), "sessions": len(rows), "out": str(out_dir)}


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args()
    result = build(Path(args.out))
    print(f"已生成 {result['projects']} 份项目档案（共 {result['sessions']} 个会话）→ {result['out']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
