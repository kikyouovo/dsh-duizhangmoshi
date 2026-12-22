#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""M2 认领注册表：把旧会话认领为队长名下的成员（只登记，不动会话本身）。

用法：
    python steward.py claim 3abd25fe --captain 项目A [--dispatchable]
    python steward.py release 3abd25fe
    python steward.py members [--captain 项目A]
    python steward.py lease 3abd25fe --take 队长ID       # 占用租约
    python steward.py lease 3abd25fe --release           # 释放租约

租约规则：同一成员同一时刻只归一个未结任务（排他）；用户直接发言视为接管，由上层调用 release。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REGISTRY_FILE = Path(os.environ.get("STEWARD_REGISTRY") or (HERE / "registry.json"))

sys.path.insert(0, str(HERE))
import session_index  # noqa: E402

DEFAULT_REGISTRY = {"version": 1, "captains": {}, "members": {}}


def _load() -> dict:
    if not REGISTRY_FILE.exists():
        return json.loads(json.dumps(DEFAULT_REGISTRY))
    try:
        data = json.loads(REGISTRY_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return json.loads(json.dumps(DEFAULT_REGISTRY))
    if not isinstance(data, dict):
        return json.loads(json.dumps(DEFAULT_REGISTRY))
    data.setdefault("captains", {})
    data.setdefault("members", {})
    return data


def _save(data: dict) -> None:
    REGISTRY_FILE.parent.mkdir(parents=True, exist_ok=True)
    temp = REGISTRY_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(REGISTRY_FILE)


def _resolve(prefix: str) -> dict | None:
    for row in session_index.load_index():
        if prefix in str(row.get("session_id", "")):
            return row
    return None


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def cmd_claim(args) -> int:
    row = _resolve(args.session)
    if not row:
        print("没找到这个会话")
        return 1
    data = _load()
    sid = row["session_id"]
    member = data["members"].get(sid) or {}
    member.update(
        {
            "captain": args.captain,
            "title": row.get("title", ""),
            "project": row.get("project", ""),
            "cwd": row.get("cwd", ""),
            "readable": True,
            "dispatchable": bool(args.dispatchable) or bool(member.get("dispatchable")),
            "claimed_at": member.get("claimed_at") or _now(),
        }
    )
    data["members"][sid] = member
    _save(data)
    print(f"已认领 {sid} → 队长「{args.captain}」可读，可派活={member['dispatchable']}")
    return 0


def cmd_release(args) -> int:
    data = _load()
    hits = [sid for sid in data["members"] if args.session in sid]
    if not hits:
        print("这个会话没有被认领")
        return 1
    for sid in hits:
        data["members"].pop(sid, None)
    _save(data)
    print("已取消认领：" + "、".join(hits))
    return 0


def cmd_members(args) -> int:
    data = _load()
    rows = list(data["members"].items())
    if args.captain:
        rows = [one for one in rows if one[1].get("captain") == args.captain]
    if not rows:
        print("还没有认领任何会话")
        return 0
    for sid, member in rows:
        lease = member.get("lease") or {}
        print(
            f"{member.get('captain'):<8} {sid}  | {member.get('title', '')} | 可读=是 可派活="
            f"{'是' if member.get('dispatchable') else '否'} | 项目={member.get('project', '')}"
            + (f" | 租约={lease.get('task', '')}" if lease else " | 空闲")
        )
    return 0


def cmd_lease(args) -> int:
    data = _load()
    hits = [sid for sid in data["members"] if args.session in sid]
    if not hits:
        print("这个会话还没有被认领")
        return 1
    member = data["members"][hits[0]]
    if args.release:
        lease = member.pop("lease", None)
        member["last_released"] = _now()
        _save(data)
        print("已释放租约" + (f"（{lease.get('task', '')}）" if lease else ""))
        return 0
    if member.get("lease"):
        print(f"租约被别人占着：{member['lease']}")
        return 1
    if not member.get("dispatchable"):
        print("这个成员没有开「可派活」，先 claim 时加 --dispatchable")
        return 1
    member["lease"] = {"task": args.task, "owner": args.from_captain or member.get("captain"), "since": _now()}
    _save(data)
    print(f"已占用租约：{member['lease']}")
    return 0


def cmd_integrate(args) -> int:
    """按项目把同工作目录下的会话批量认领到队长名下。"""
    keyword = str(args.project or "").strip().lower()
    if not keyword:
        print("需要项目关键词")
        return 1
    rows = [r for r in session_index.load_index()
            if keyword in str(r.get("cwd", "")).lower() or keyword in str(r.get("project", "")).lower()]
    if not rows:
        print("没有这个项目的会话")
        return 0
    data = _load()
    for row in rows:
        sid = row["session_id"]
        if args.dry_run:
            print(f"[预览] {sid} | {row.get('title', '')} | 项目={row.get('project', '')}")
            continue
        member = data["members"].get(sid) or {}
        member.update({
            "captain": args.captain,
            "title": row.get("title", ""),
            "project": row.get("project", ""),
            "cwd": row.get("cwd", ""),
            "readable": True,
            "dispatchable": bool(args.dispatchable) or bool(member.get("dispatchable")),
            "claimed_at": member.get("claimed_at") or _now(),
        })
        data["members"][sid] = member
    if not args.dry_run:
        _save(data)
        print(f"已把 {len(rows)} 个会话认领到队长「{args.captain}」名下（可派活={args.dispatchable}）")
    else:
        print(f"共 {len(rows)} 个会话（预览，未写入）")
    return 0


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="队长认领/成员注册表")
    sub = parser.add_subparsers(dest="cmd", required=True)
    claim = sub.add_parser("claim")
    claim.add_argument("session")
    claim.add_argument("--captain", required=True)
    claim.add_argument("--dispatchable", action="store_true")
    claim.set_defaults(func=cmd_claim)
    release = sub.add_parser("release")
    release.add_argument("session")
    release.set_defaults(func=cmd_release)
    members = sub.add_parser("members")
    members.add_argument("--captain", default="")
    members.set_defaults(func=cmd_members)
    lease = sub.add_parser("lease")
    lease.add_argument("session")
    lease.add_argument("--task", default="")
    lease.add_argument("--from-captain", default="")
    group = lease.add_mutually_exclusive_group(required=True)
    group.add_argument("--take", action="store_true")
    group.add_argument("--release", action="store_true")
    lease.set_defaults(func=cmd_lease)
    integrate = sub.add_parser("integrate")
    integrate.add_argument("project")
    integrate.add_argument("--captain", required=True)
    integrate.add_argument("--dispatchable", action="store_true")
    integrate.add_argument("--dry-run", action="store_true")
    integrate.set_defaults(func=cmd_integrate)
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
