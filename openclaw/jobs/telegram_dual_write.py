#!/usr/bin/env python3
"""LUM-59 / LUM-82: post a reminder to one Telegram topic without replacing Slack delivery.

Reads token, chat id, and topic thread ids from OpenClaw secrets. Never prints them.
Skips empty output and NO_REPLY so silent cron runs stay silent.

LUM-82 tidy format (emoji title, optional buttons, silent/loud, HTML fallback)
is behind TELEGRAM_TIDY=1 (default off), also readable from
~/.openclaw/state/telegram-tidy.flags. TELEGRAM_TIDY_CATEGORIES (comma-separated
category keys: life, staff_pay, jobs, urgent) scopes the enablement; categories
not in the list keep the legacy payload. ✅已处理 buttons also need
TELEGRAM_TIDY_ACK=1 and the same category scope.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

try:
    from zoneinfo import ZoneInfo
    _MELBOURNE = ZoneInfo("Australia/Melbourne")
except Exception:  # pragma: no cover
    _MELBOURNE = timezone(timedelta(hours=11))

SECRETS = Path(os.environ.get("OPENCLAW_SECRETS_DIR", "/home/ubuntu/.openclaw/secrets"))
LOG = Path(os.environ.get("OPENCLAW_TG_LOG", "/home/ubuntu/.openclaw/state/telegram-dual-write.log"))
# Plain KEY=VALUE flags. Environment variables win. Default path has both flags off.
FLAGS_FILE = Path(os.environ.get("TELEGRAM_TIDY_FLAGS", "/home/ubuntu/.openclaw/state/telegram-tidy.flags"))
NO_REPLY_MARKERS = {"NO_REPLY", "(would not post / NO_REPLY)"}
CATEGORY_NAMES = {
    "life": "Life",
    "staff_pay": "Staff & Pay",
    "jobs": "Jobs",
    "urgent": "Urgent Jobs",
}
KIND_RE = re.compile(r"^[a-z][a-z0-9_]{0,20}$")
REF_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
# Life / Staff & Pay are silent; Urgent Jobs and Jobs stay loud.
# Severe weather is the Life exception (explicit --loud / kind=weather_severe / --severe).
SILENT_CATEGORIES = {"life", "staff_pay"}
LOUD_KINDS = {"weather_severe", "urgent", "enquiry", "site_health", "chase", "visit"}


def flags_from_file(path: Path | None = None) -> dict[str, str]:
    target = path or FLAGS_FILE
    out: dict[str, str] = {}
    try:
        if not target.is_file():
            return out
        for line in target.read_text(encoding="utf-8").splitlines():
            raw = line.strip()
            if not raw or raw.startswith("#") or "=" not in raw:
                continue
            key, value = raw.split("=", 1)
            key = key.strip()
            if key in {"TELEGRAM_TIDY", "TELEGRAM_TIDY_ACK", "TELEGRAM_TIDY_CATEGORIES"}:
                out[key] = value.strip()
    except Exception:
        return out
    return out


def env_flag(*names: str, default: bool = False) -> bool:
    truthy = {"1", "true", "yes", "on"}
    for name in names:
        if name in os.environ:
            return os.environ[name].strip().lower() in truthy
    file_vals = flags_from_file()
    for name in names:
        if name in file_vals:
            return file_vals[name].strip().lower() in truthy
    return default


def flag_raw(name: str) -> str | None:
    if name in os.environ:
        return os.environ[name]
    return flags_from_file().get(name)


def tidy_enabled(cli: bool = False) -> bool:
    return bool(cli) or env_flag("TELEGRAM_TIDY")


def ack_enabled() -> bool:
    return env_flag("TELEGRAM_TIDY_ACK")


def tidy_categories() -> set[str] | None:
    """None = no scope (all categories if the master flag is on)."""
    raw = flag_raw("TELEGRAM_TIDY_CATEGORIES")
    if raw is None or not raw.strip():
        return None
    allowed = set()
    for part in raw.split(","):
        key = part.strip()
        if key in CATEGORY_NAMES:
            allowed.add(key)
    return allowed


def tidy_enabled_for(category: str, cli: bool = False) -> bool:
    # --tidy on a single call bypasses the category scope (wrappers never pass it).
    if cli:
        return True
    if not tidy_enabled(False):
        return False
    allowed = tidy_categories()
    if allowed is None:
        return True
    return category in allowed


def melbourne_now() -> datetime:
    return datetime.now(_MELBOURNE)


def _log(line: str) -> None:
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        if not LOG.exists():
            LOG.touch(mode=0o600)
        else:
            LOG.chmod(0o600)
        ts = melbourne_now().strftime("%Y-%m-%d %H:%M:%S %Z")
        with LOG.open("a", encoding="utf-8") as f:
            f.write(f"{ts} {line}\n")
    except Exception:
        # Never let logging crash a reminder job.
        pass


_SLACK_LINK_RE = re.compile(r"<(https?://[^|>]+)(?:\|([^>]+))?>")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_HTML_BR_RE = re.compile(r"<br\s*/?>", re.I)
_HTML_A_RE = re.compile(r'<a\s+href="([^"]*)"[^>]*>(.*?)</a>', re.I | re.S)


def slack_to_telegram_html(text: str) -> str:
    """Convert Slack mrkdwn links and *bold*/_italic_ to Telegram HTML.

    Other jobs still emit Slack-style <url|label> text; enquiry alerts need
    clickable Gmail and SMS links. Plain https URLs stay visible and are escaped.
    """

    def fmt_plain(chunk: str) -> str:
        s = html.escape(chunk, quote=False)
        s = re.sub(r"(?<![\w*])\*(.+?)\*(?!\*)", r"<b>\1</b>", s)
        s = re.sub(r"(?<![\w_])_(.+?)_(?!_)", r"<i>\1</i>", s)
        return s

    out: list[str] = []
    last = 0
    for m in _SLACK_LINK_RE.finditer(text or ""):
        out.append(fmt_plain(text[last:m.start()]))
        url = html.unescape(m.group(1))
        label = m.group(2) if m.group(2) is not None else url
        out.append(f'<a href="{html.escape(url, quote=True)}">{html.escape(label, quote=False)}</a>')
        last = m.end()
    out.append(fmt_plain((text or "")[last:]))
    return "".join(out)


def html_to_plain(text: str) -> str:
    """Strip Telegram HTML for the parse-error fallback. Link labels stay; URLs are dropped."""
    s = _HTML_BR_RE.sub("\n", text or "")
    s = _HTML_A_RE.sub(lambda m: m.group(2), s)
    s = s.replace("<b>", "").replace("</b>", "").replace("<i>", "").replace("</i>", "")
    s = s.replace("<strong>", "").replace("</strong>", "").replace("<em>", "").replace("</em>", "")
    s = _HTML_TAG_RE.sub("", s)
    return html.unescape(s)


def format_tidy_html(emoji: str, title: str, details: list[str]) -> str:
    """One title line (emoji + bold) and at most two escaped detail lines."""
    title_text = (title or "").strip()
    mark = (emoji or "").strip()
    head = " ".join(p for p in (mark, f"<b>{html.escape(title_text, quote=False)}</b>" if title_text else "") if p)
    lines = [head] if head else []
    for raw in details:
        bit = (raw or "").strip()
        if not bit:
            continue
        lines.append(html.escape(bit, quote=False))
        if len(lines) >= 3:  # title + 2 details
            break
    return "\n".join(lines)


def default_ack_ref(kind: str, now: datetime | None = None) -> str:
    stamp = now or melbourne_now()
    if kind in {"salary", "timeline", "van_timeline"}:
        return stamp.strftime("%Y-%m")
    return stamp.strftime("%Y-%m-%d")


def parse_url_buttons(raw: str | None) -> list[dict[str, str]]:
    if not (raw or "").strip():
        return []
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(data, list):
        return []
    out: list[dict[str, str]] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").strip()
        url = str(item.get("url") or "").strip()
        if text and url.startswith(("http://", "https://")):
            out.append({"text": text, "url": url})
    return out


def ack_callback_data(kind: str, ref: str) -> str | None:
    if not KIND_RE.match(kind or "") or not REF_RE.match(ref or ""):
        return None
    data = f"hd.{kind}.{ref}"
    if len(data.encode("utf-8")) > 64:
        return None
    return data


def button_row_sizes(n: int) -> list[int]:
    """Split n URL buttons into rows of 2-3 (no lone button when avoidable)."""
    if n <= 0:
        return []
    if n <= 3:
        return [n]
    sizes: list[int] = []
    while n > 0:
        if n == 4:
            sizes += [2, 2]
            break
        if n <= 3:
            sizes.append(n)
            break
        sizes.append(3)
        n -= 3
    return sizes


def build_keyboard(url_buttons: list[dict[str, str]], ack_data: str | None) -> dict[str, Any] | None:
    rows: list[list[dict[str, str]]] = []
    idx = 0
    for size in button_row_sizes(len(url_buttons)):
        rows.append(list(url_buttons[idx:idx + size]))
        idx += size
    if ack_data:
        rows.append([{"text": "✅已处理", "callback_data": ack_data}])
    if not rows:
        return None
    return {"inline_keyboard": rows}


def should_silence(category: str, kind: str, severe: bool, override: str | None) -> bool:
    if override == "loud":
        return False
    if override == "silent":
        return True
    if severe or kind in LOUD_KINDS:
        return False
    return category in SILENT_CATEGORIES


def load_secrets(category: str) -> tuple[str, str, int]:
    token = (SECRETS / "telegram_bot_token").read_text().strip()
    chat_id = (SECRETS / "telegram_chat_id").read_text().strip()
    topics = json.loads((SECRETS / "telegram_topic_ids.json").read_text())
    entry = topics[category]
    tid = int(entry["message_thread_id"])
    if not token or not chat_id or tid <= 0:
        raise RuntimeError("incomplete telegram secrets")
    return token, chat_id, tid


def should_skip(text: str) -> bool:
    stripped = text.strip()
    return (not stripped) or stripped in NO_REPLY_MARKERS


def _redact_desc(desc: str, token: str = "") -> str:
    text = desc or ""
    if token and token in text:
        text = text.replace(token, "***")
    # Never keep numeric ids that might be a chat or thread id.
    text = re.sub(r"-?\d{6,}", "***", text)
    return text[:160]


def _telegram_send(token: str, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode())
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            data = json.loads(raw)
        except Exception:
            data = {"ok": False, "description": "http_error"}
        status = e.code
        if "description" in data:
            data["description"] = _redact_desc(str(data.get("description") or ""), token)
    return status, data


def build_payload_body(
    *,
    category: str,
    raw_text: str,
    tidy: bool,
    kind: str,
    emoji: str,
    title: str,
    details: list[str],
    severe: bool,
    loud_override: str | None,
    url_buttons: list[dict[str, str]],
    use_ack: bool,
    ack_ref: str,
) -> tuple[str, dict[str, Any], dict[str, Any]]:
    """Return (html_text, send_fields_without_secrets, meta)."""
    if tidy and title.strip():
        html_text = format_tidy_html(emoji, title, details).strip()
    else:
        html_text = slack_to_telegram_html(raw_text).strip()
    fields: dict[str, Any] = {
        "text": html_text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    silent = False
    keyboard = None
    ack_data = None
    if tidy:
        silent = should_silence(category, kind, severe, loud_override)
    elif loud_override == "silent":
        # Fuel silent (2026-12-08): an explicit per-call --silent works even when
        # tidy is off for this category. Without --silent, non-tidy calls are unchanged.
        silent = True
    if silent:
        fields["disable_notification"] = True
    if tidy:
        if use_ack and kind:
            ack_data = ack_callback_data(kind, ack_ref or default_ack_ref(kind))
    # Fuel nav (2026-12-08): URL buttons passed via --buttons are attached even
    # when tidy is off for this category. Silence and ✅ ack stay tidy-only.
    if tidy or url_buttons:
        keyboard = build_keyboard(url_buttons, ack_data if (tidy and use_ack) else None)
        if keyboard:
            fields["reply_markup"] = keyboard
    meta = {
        "kind": kind or "-",
        "tidy": int(tidy),
        "ack": int(bool(use_ack and ack_data)),
        "silent": int(silent),
        "buttons": int(bool(keyboard)),
        "severe": int(bool(severe)),
        "chars": len(html_text),
    }
    return html_text, fields, meta


def _print_dry_run(category: str, fields: dict[str, Any], meta: dict[str, Any]) -> None:
    topic = CATEGORY_NAMES[category]
    if not meta.get("tidy"):
        preview = fields["text"].replace("\n", " | ")
        if len(preview) > 200:
            preview = preview[:200] + "..."
        print(
            f"DRY_RUN category={category} topic={topic} parse_mode=HTML "
            f"would_send=True chars={meta['chars']} preview={preview}"
        )
        return
    silent = "🔇" if meta.get("silent") else "🔔"
    print(
        f"DRY_RUN category={category} topic={topic} kind={meta['kind']} "
        f"tidy=1 ack={meta['ack']} silent={meta['silent']} {silent} "
        f"parse_mode=HTML disable_web_page_preview=True buttons={meta['buttons']} "
        f"would_send=True chars={meta['chars']}"
    )
    print("---message---")
    print(fields["text"])
    print("---end---")
    markup = fields.get("reply_markup") or {}
    rows = markup.get("inline_keyboard") or []
    if rows:
        print("---buttons---")
        for row in rows:
            labels = []
            for btn in row:
                if "url" in btn:
                    labels.append(f"{btn['text']} (url)")
                elif "callback_data" in btn:
                    labels.append(f"{btn['text']} (callback={btn['callback_data']})")
                else:
                    labels.append(btn.get("text") or "?")
            print(" | ".join(labels))
        print("---end---")


def send(
    category: str,
    text: str,
    dry_run: bool = False,
    *,
    tidy: bool = False,
    kind: str = "",
    emoji: str = "",
    title: str = "",
    details: list[str] | None = None,
    severe: bool = False,
    loud_override: str | None = None,
    url_buttons: list[dict[str, str]] | None = None,
    use_ack: bool = False,
    ack_ref: str = "",
) -> int:
    if should_skip(text) and not (tidy and title.strip()):
        _log(f"category={category} kind={kind or '-'} skip=NO_REPLY_or_empty dry_run={dry_run} tidy={int(tidy)}")
        if dry_run:
            print(f"DRY_RUN category={category} topic={CATEGORY_NAMES[category]} skip=NO_REPLY_or_empty")
        return 0
    html_text, fields, meta = build_payload_body(
        category=category,
        raw_text=text,
        tidy=tidy,
        kind=kind,
        emoji=emoji,
        title=title,
        details=details or [],
        severe=severe,
        loud_override=loud_override,
        url_buttons=url_buttons or [],
        use_ack=use_ack,
        ack_ref=ack_ref,
    )
    if not html_text.strip():
        _log(f"category={category} kind={meta['kind']} skip=empty_tidy dry_run={dry_run}")
        if dry_run:
            print(f"DRY_RUN category={category} topic={CATEGORY_NAMES[category]} skip=NO_REPLY_or_empty")
        return 0
    if dry_run:
        _print_dry_run(category, fields, meta)
        _log(
            f"category={category} topic={CATEGORY_NAMES[category]} kind={meta['kind']} "
            f"dry_run=True would_send=True tidy={meta['tidy']} ack={meta['ack']} "
            f"silent={meta['silent']} buttons={meta['buttons']} chars={meta['chars']}"
        )
        return 0
    token, chat_id, thread_id = load_secrets(category)
    payload = {
        **fields,
        "chat_id": chat_id,
        "message_thread_id": thread_id,
    }
    status, data = _telegram_send(token, payload)
    fallback = 0
    if (not data.get("ok")) and payload.get("parse_mode") == "HTML" and status == 400:
        fallback = 1
        plain = dict(payload)
        plain.pop("parse_mode", None)
        plain["text"] = html_to_plain(html_text)
        status, data = _telegram_send(token, plain)
    ok = bool(data.get("ok"))
    result = data.get("result") or {}
    # Confirm it landed in a topic without printing ids.
    is_topic = bool(result.get("is_topic_message") or result.get("message_thread_id"))
    message_id = result.get("message_id") if isinstance(result.get("message_id"), int) else None
    msg_ok = ok and message_id is not None
    desc = _redact_desc(str(data.get("description") or ""), token)
    mid = message_id if message_id is not None else "-"
    _log(
        f"category={category} topic={CATEGORY_NAMES[category]} kind={meta['kind']} "
        f"ok={ok} http={status} message_id={mid} msg_id_present={msg_ok} "
        f"is_topic_message={is_topic} tidy={meta['tidy']} ack={meta['ack']} "
        f"silent={meta['silent']} buttons={meta['buttons']} fallback={fallback} desc={desc}"
    )
    if not msg_ok:
        print(f"telegram_dual_write failed category={category} http={status}", file=sys.stderr)
        return 1
    return 0


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--category", required=True, choices=sorted(CATEGORY_NAMES))
    p.add_argument("--text", default=None, help="Message text; default is stdin")
    p.add_argument("--dry-run", action="store_true", help="Print what would be sent; do not call Telegram")
    p.add_argument("--tidy", action="store_true", help="Enable tidy format for this call (or set TELEGRAM_TIDY=1)")
    p.add_argument("--kind", default="", help="Message kind for logging, silence rules, and hd.<kind>.<ref>")
    p.add_argument("--emoji", default="", help="Title emoji when TELEGRAM_TIDY=1")
    p.add_argument("--title", default="", help="Bold title when TELEGRAM_TIDY=1")
    p.add_argument("--detail", action="append", default=[], help="Detail line (repeat, max 2 used) when tidy")
    p.add_argument("--buttons", default="", help="JSON list of {text,url} buttons; used only when tidy")
    p.add_argument("--ack-ref", default="", help="Ref for hd.<kind>.<ref>; used only when TELEGRAM_TIDY_ACK=1")
    p.add_argument("--severe", action="store_true", help="Treat as a severe weather warning (loud)")
    loud = p.add_mutually_exclusive_group()
    loud.add_argument("--silent", action="store_const", const="silent", dest="loud_override")
    loud.add_argument("--loud", action="store_const", const="loud", dest="loud_override")
    args = p.parse_args()
    text = args.text if args.text is not None else sys.stdin.read()
    dry = args.dry_run or env_flag("TELEGRAM_DUAL_WRITE_DRY_RUN")
    tidy = tidy_enabled_for(args.category, args.tidy)
    kind = (args.kind or "").strip()
    if kind and not KIND_RE.match(kind):
        print("telegram_dual_write error: invalid kind", file=sys.stderr)
        return 1
    use_ack = tidy and ack_enabled()
    try:
        return send(
            args.category,
            text,
            dry_run=dry,
            tidy=tidy,
            kind=kind,
            emoji=args.emoji,
            title=args.title,
            details=args.detail,
            severe=args.severe or kind == "weather_severe",
            loud_override=args.loud_override,
            url_buttons=parse_url_buttons(args.buttons),
            use_ack=use_ack,
            ack_ref=(args.ack_ref or "").strip(),
        )
    except Exception as e:
        _log(f"category={args.category} kind={kind or '-'} exception={type(e).__name__}")
        print(f"telegram_dual_write error: {type(e).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
