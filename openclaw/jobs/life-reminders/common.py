#!/usr/bin/env python3
"""Shared helpers for LUM-20 / LUM-21 OpenClaw life-reminder jobs.

Standalone: do not import oro_common, and do not touch existing jobs.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

MELBOURNE = ZoneInfo("Australia/Melbourne")
NO_REPLY = "NO_REPLY"
USER_AGENT = "EmoroOpenClaw/1.0 (personal non-commercial reminders)"
ROOT = Path(__file__).resolve().parent
STATE_DIR = Path(os.environ.get("LIFE_STATE_DIR") or Path.home() / ".openclaw" / "state" / "life-reminders")
SECRETS_DIR = Path(os.environ.get("OPENCLAW_SECRETS") or Path.home() / ".openclaw" / "secrets")


def melbourne_now() -> datetime:
    raw = os.environ.get("LIFE_NOW") or os.environ.get("NOW")
    if raw:
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=MELBOURNE)
        return dt.astimezone(MELBOURNE)
    return datetime.now(MELBOURNE)


def weekday_zh(d) -> str:
    return "一二三四五六日"[d.weekday()]


def format_day(d) -> str:
    return f"{d.month}月{d.day}日周{weekday_zh(d)}"


def ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def job_log(name: str, message: str) -> None:
    ensure_dir(STATE_DIR)
    line = f"{melbourne_now().isoformat(timespec='seconds')} {name}: {message}\n"
    path = STATE_DIR / "jobs.log"
    with path.open("a", encoding="utf-8") as f:
        f.write(line)


def _strip_inline_comment(s: str) -> str:
    in_q = None
    i = 0
    while i < len(s):
        ch = s[i]
        if in_q:
            if ch == "\\" and i + 1 < len(s):
                i += 2
                continue
            if ch == in_q:
                in_q = None
            i += 1
            continue
        if ch in ("'", '"'):
            in_q = ch
            i += 1
            continue
        if ch == "#" and (i == 0 or s[i - 1].isspace()):
            return s[:i].rstrip()
        i += 1
    return s


def _parse_scalar(raw: str):
    s = raw.strip()
    if s in ("", "~", "null", "Null"):
        return None
    if s in ("true", "True", "yes"):
        return True
    if s in ("false", "False", "no"):
        return False
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        return s[1:-1]
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        return [_parse_scalar(part) for part in inner.split(",")]
    try:
        if any(c in s for c in ".eE") and s.replace(".", "").replace("-", "").replace("+", "").replace("e", "").replace("E", "").isdigit():
            return float(s)
        return int(s)
    except ValueError:
        return s


def _simple_yaml_load(text: str):
    """Minimal YAML subset for our config files if PyYAML is absent."""
    root: dict = {}
    # (indent, container)
    stack: list[tuple[int, object]] = [(-1, root)]
    # If the last assignment was `key:` with no value, remember where to
    # attach a nested dict or list.
    open_assign: tuple[dict, str] | None = None

    def container_for(indent: int):
        nonlocal open_assign
        while stack and stack[-1][0] >= indent:
            stack.pop()
        return stack[-1][1]

    for raw in text.splitlines():
        if raw.strip() == "" or raw.lstrip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        stripped = _strip_inline_comment(raw.strip())
        if not stripped:
            continue
        if stripped.startswith("- "):
            parent = container_for(indent)
            if open_assign is not None:
                holder, key = open_assign
                empty = holder.get(key)
                if empty == {}:
                    lst = []
                    holder[key] = lst
                    stack[:] = [(ind, lst if obj is empty else obj) for ind, obj in stack]
                    parent = lst
                open_assign = None
            if not isinstance(parent, list):
                raise ValueError(f"list item without a list: {raw}")
            item_raw = stripped[2:]
            if ":" in item_raw and not item_raw.startswith(("'", '"', "{", "[")):
                key, _, val = item_raw.partition(":")
                obj = {key.strip(): _parse_scalar(val) if val.strip() else {}}
                parent.append(obj)
                # Stack at the dash indent so following keys (e.g. date: under
                # - name:) attach to this object, not to the parent list.
                stack.append((indent, obj))
                if not val.strip():
                    open_assign = (obj, key.strip())
            else:
                parent.append(_parse_scalar(item_raw))
            continue
        if ":" in stripped:
            key, _, val = stripped.partition(":")
            key = key.strip()
            val = val.strip()
            parent = container_for(indent)
            if not isinstance(parent, dict):
                raise ValueError(f"mapping entry not in a map: {raw}")
            if val == "":
                parent[key] = {}
                stack.append((indent, parent[key]))
                open_assign = (parent, key)
            else:
                parent[key] = _parse_scalar(val)
                open_assign = None
            continue
        raise ValueError(f"cannot parse yaml line: {raw}")
    return root


def load_yaml(path: Path) -> dict:
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore
        data = yaml.safe_load(text) or {}
    except ImportError:
        data = _simple_yaml_load(text) or {}
    if not isinstance(data, dict):
        raise ValueError(f"config must be a mapping: {path}")
    return data


def load_json(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data) -> None:
    ensure_dir(path.parent)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def http_get(url: str, *, headers: dict | None = None, timeout: int = 30) -> tuple[int, bytes]:
    hdrs = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read() or b""


def http_get_retry(url: str, *, headers: dict | None = None, timeout: int = 30, retries: int = 1) -> bytes:
    last_err = None
    for attempt in range(retries + 1):
        try:
            status, body = http_get(url, headers=headers, timeout=timeout)
            if status >= 400:
                raise RuntimeError(f"HTTP {status} for {url}: {body[:200]!r}")
            return body
        except Exception as e:
            last_err = e
            if attempt >= retries:
                break
    raise RuntimeError(str(last_err))


def emit(text: str | None, *, dry_run: bool = False, log_path: Path | None = None) -> int:
    """Print Slack text, or NO_REPLY when silent.

    dry-run never relies on OpenClaw delivery: it writes the would-be
    message to a log file and still prints NO_REPLY on stdout so a
    mistaken cron hook cannot post to Slack.
    """
    shown = text.strip() if text and text.strip() and text.strip() != NO_REPLY else None
    if dry_run:
        payload = shown or "(would not post / NO_REPLY)"
        if log_path:
            ensure_dir(log_path.parent)
            log_path.write_text(payload + "\n", encoding="utf-8")
        print(payload, file=sys.stderr)
        print(NO_REPLY)
        return 0
    print(shown if shown else NO_REPLY)
    return 0
