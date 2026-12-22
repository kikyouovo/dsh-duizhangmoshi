#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""给页面用：取某个会话最近 N 条对话（用户发言 + 助手回复文本）。只读。

用法：python transcript.py <会话id片段> [--limit 40] [--json]
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import session_index as si  # noqa: E402


def _fmt(ms) -> str:
    try:
        return datetime.fromtimestamp(int(ms) / 1000).strftime("%m-%d %H:%M")
    except Exception:  # noqa: BLE001
        return ""


def read_transcript(session_id: str, limit: int = 40) -> list[dict]:
    rows = si.load_index()
    hit = next((r for r in rows if session_id in str(r.get("session_id", ""))), None)
    if not hit:
        return []
    path = Path(hit["path"])
    messages = []
    for event in si.read_events(path):
        kind = event.get("type")
        if kind not in ("user/message", "assistant/message"):
            continue
        data = event.get("data") or {}
        message = data.get("message") if isinstance(data.get("message"), dict) else data
        content = message.get("content") or []
        if isinstance(content, str):
            content = [{"type": "text", "text": content}]
        text = "\n".join(
            item.get("text") or ""
            for item in content
            if isinstance(item, dict) and item.get("type") == "text" and item.get("text")
        ).strip()
        if kind == "user/message":
            source = (message.get("source") or {}).get("kind") or ""
            if source not in ("user", ""):
                continue
            if not text or text.startswith("<system-reminder>"):
                continue
        else:
            if not text:
                continue
        messages.append({"role": "user" if kind == "user/message" else "assistant",
                         "text": text[:4000], "time": _fmt(event.get("time"))})
    return messages[-limit:]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("session")
    parser.add_argument("--limit", type=int, default=40)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    messages = read_transcript(args.session, args.limit)
    if args.json:
        print(json.dumps(messages, ensure_ascii=False))
    else:
        for one in messages:
            print(f"[{one['time']}] {one['role']}> {one['text'][:200]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
