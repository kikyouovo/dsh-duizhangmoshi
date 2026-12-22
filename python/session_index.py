#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""M1 只读会话索引：扫描 DSH 会话文件，列出会话、按项目筛选、给出单会话摘要。

只读：本脚本只打开 ~/.dsh/sessions 下的文件读取，不写回、不注入。
依赖：pip install zstandard

用法：
    python session_index.py list                  # 全部会话，按最近活跃倒序
    python session_index.py list --project 报告审查
    python session_index.py list --limit 10 --json
    python session_index.py show 3abd25fe         # 会话 id 前缀即可
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path

import zstandard

SESSIONS_ROOT = Path(os.environ.get("DSH_HOME") or (Path.home() / ".dsh")) / "sessions"
SNIPPET = 160


def _short(text: str, limit: int = SNIPPET) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _when(ms) -> str:
    try:
        return datetime.fromtimestamp(int(ms) / 1000).strftime("%Y-%m-%d %H:%M")
    except Exception:  # noqa: BLE001
        return ""


def read_events(path: Path) -> list[dict]:
    """流式解压（会话文件是多帧拼接，普通单帧解压只能拿到第一段）。"""
    with path.open("rb") as handle:
        reader = zstandard.ZstdDecompressor().stream_reader(handle, read_across_frames=True)
        raw = reader.read()
    events = []
    for line in raw.decode("utf-8", "replace").split("\n"):
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return events


def summarize(path: Path) -> dict | None:
    events = read_events(path)
    header = next((e for e in events if e.get("type") == "session"), None)
    if not header:
        return None
    title = ""
    title_source = ""
    model = ""
    turns = user_count = assistant_count = tool_calls = 0
    last_time = header.get("createdAt") or 0
    last_user = ""
    last_assistant = ""
    user_texts: list[str] = []
    for event in events:
        kind = event.get("type")
        when = event.get("time") or 0
        if when > last_time:
            last_time = when
        data = event.get("data") or {}
        if kind == "turn/start":
            turns += 1
        elif kind == "tool/call":
            tool_calls += 1
        elif kind == "session/title":
            title = str(data.get("title") or "").strip() or title
            title_source = (data.get("source") or {}).get("kind") or ""
        elif kind == "model/selection":
            provider = str(data.get("provider") or "")
            name = str(data.get("model") or "")
            if name:
                model = f"{provider}/{name}" if provider else name
        elif kind == "request/header":
            config = ((data.get("header") or {}).get("config") or {})
            provider = str(config.get("provider") or "")
            name = str(config.get("model") or "")
            if name and not model:
                model = f"{provider}/{name}" if provider else name
        elif kind == "user/message" or kind == "assistant/message":
            message = data.get("message") if isinstance(data.get("message"), dict) else data
            content = message.get("content") or []
            if isinstance(content, str):
                content = [{"type": "text", "text": content}]
            texts = [
                item.get("text") or ""
                for item in content
                if isinstance(item, dict) and item.get("type") == "text"
            ]
            text = "\n".join(t for t in texts if t).strip()
            if kind == "user/message":
                source = (message.get("source") or {}).get("kind") or ""
                if source not in ("user", ""):
                    # 定时任务/子代理/提醒注入的不算用户本人发言
                    continue
                if text.startswith("<system-reminder>") or not text:
                    continue
                user_count += 1
                user_texts.append(text)
                last_user = text
            else:
                assistant_count += 1
                if text:
                    last_assistant = text
    cwd = str(header.get("cwd") or "").replace("\\\\", "\\")
    preset = str(header.get("agentPreset") or "")
    return {
        "session_id": str(header.get("id") or path.parent.name),
        "workspace": path.parent.parent.name,
        "cwd": cwd,
        "preset": preset,
        "project": Path(cwd).name if cwd else "",
        "title": title or _short(user_texts[0], 40) if user_texts else title,
        "title_source": title_source,
        "model": model,
        "created_at": _when(header.get("createdAt")),
        "last_active": _when(last_time),
        "last_active_raw": int(last_time or 0),
        "turns": turns,
        "user_messages": user_count,
        "assistant_messages": assistant_count,
        "tool_calls": tool_calls,
        "last_user": _short(last_user, 120),
        "last_assistant": _short(last_assistant, 200),
        "path": str(path),
    }


def load_index(root: Path = SESSIONS_ROOT) -> list[dict]:
    rows = []
    if not root.exists():
        return rows
    for path in sorted(root.rglob("session.v4.jsonl.zstd")):
        try:
            row = summarize(path)
        except Exception as error:  # noqa: BLE001
            rows.append({"session_id": path.parent.name, "project": path.parent.parent.name,
                         "title": "(读取失败)", "error": str(error)[:80], "last_active_raw": 0})
            continue
        if row:
            rows.append(row)
    rows.sort(key=lambda one: one.get("last_active_raw", 0), reverse=True)
    return rows


def cmd_list(args) -> int:
    rows = load_index()
    if args.project:
        needle = args.project.lower()
        rows = [r for r in rows if needle in str(r.get("cwd", "")).lower()
                or needle in str(r.get("project", "")).lower()
                or needle in str(r.get("title", "")).lower()]
    rows = rows[: args.limit] if args.limit else rows
    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return 0
    if not rows:
        print("没有符合条件的会话")
        return 0
    for row in rows:
        print(f"{row['last_active']}  {row['project']}  | {row['title']} | 模型 {row['model'] or '?'} "
              f"| {row['turns']} 轮 {row['user_messages']} 条发言")
        print(f"    {row['session_id']}  最近发言: {row.get('last_user', '')}")
    return 0


def cmd_show(args) -> int:
    rows = load_index()
    match = [r for r in rows if args.session in str(r.get("session_id", ""))]
    if not match:
        print("没找到这个会话")
        return 1
    row = match[0]
    if args.json:
        print(json.dumps(row, ensure_ascii=False, indent=2))
        return 0
    print(f"会话   {row['session_id']}")
    print(f"标题   {row['title']}")
    print(f"项目   {row['cwd']}")
    print(f"模型   {row['model'] or '?'}")
    print(f"时间   {row['created_at']} → {row['last_active']}")
    print(f"规模   {row['turns']} 轮 / {row['user_messages']} 条用户发言 / "
          f"{row['assistant_messages']} 条回复 / {row['tool_calls']} 次工具调用")
    print(f"最近发言  {row['last_user']}")
    print(f"最近回复  {row['last_assistant']}")
    return 0


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="DSH 会话只读索引")
    sub = parser.add_subparsers(dest="cmd", required=True)
    listing = sub.add_parser("list")
    listing.add_argument("--project", default="")
    listing.add_argument("--limit", type=int, default=20)
    listing.add_argument("--json", action="store_true")
    listing.set_defaults(func=cmd_list)
    showing = sub.add_parser("show")
    showing.add_argument("session")
    showing.add_argument("--json", action="store_true")
    showing.set_defaults(func=cmd_show)
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
