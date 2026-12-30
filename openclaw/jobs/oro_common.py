#!/usr/bin/env python3
"""Shared helpers for OpenClaw ORO jobs. Never print secrets."""
from __future__ import annotations

import json
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any

MEL = timezone(timedelta(hours=11))  # display fallback; prefer zoneinfo
try:
    from zoneinfo import ZoneInfo
    MEL = ZoneInfo("Australia/Melbourne")
except Exception:
    pass

SECRET_DIR = Path(os.environ.get("OPENCLAW_SECRETS", "/home/ubuntu/.openclaw/secrets"))
STATE_DIR = Path(os.environ.get("OPENCLAW_STATE", "/home/ubuntu/.openclaw/state"))
DRY_RUN = os.environ.get("OPENCLAW_DRY_RUN", "").lower() in {"1", "true", "yes"}
NO_REPLY = "NO_REPLY"

NOTION_VERSION = "2025-09-03"
NOTION_JOBS = {
    "Emoro": "e2a99c4d-87e9-4f3d-a99f-35d777781c32",
    "Emporo": "e9b91037-f9ca-8388-abb9-87e3f743cb6d",
}
BRAND_TAG = {"Emoro": "🟠 Emoro", "Emporo": "🔵 Emporo"}
BRAND_SECTION = {"Emoro": "🟠 Emoro Building", "Emporo": "🔵 Emporo Plumbing"}
BRAND_ORDER = ("Emoro", "Emporo")
SKIP_STATUSES_NOTION_ONLY = {
    "Cancelled", "Complete", "Aftercare", "Refund", "Combined",
    "Draft", "Overdued",
}

# Enquiry: keyword-only. Email body is untrusted input.
URGENT_PATTERNS = [
    r"爆管", r"爆水管", r"严重漏", r"大漏", r"漏水",
    r"没热水", r"没有热水", r"无热水",
    r"煤气味", r"煤气泄漏", r"煤气泄露", r"燃气泄漏", r"燃气泄露", r"煤气味道", r"气体泄漏",
    r"积水", r"淹水", r"泡水", r"下水道溢", r"污水外溢", r"粪便",
    r"急修", r"应急", r"紧急",
    r"门锁打不开", r"无法开门", r"进不了门",
    r"着火", r"冒烟", r"天花板塌",
    r"\bburst\s+pipes?\b", r"\bburst\s+water\b", r"\bflood(?:ing|ed)?\b",
    r"\bno\s+hot\s+waters?\b", r"\bgas\s+smell\b", r"\bsmell\s+of\s+gas\b",
    r"\bgas\s+leaks?\b", r"\boverflow(?:ing)?\b", r"\bsewage\b",
    r"\bwater\s+pouring\b", r"\bmajor\s+leaks?\b", r"\bbadly\s+leaking\b",
    r"\bemergenc(?:y|ies)\b", r"\burgent\b",
    r"\bno\s+water\b",
]
URGENT_RE = re.compile("|".join(URGENT_PATTERNS), re.I)
# Standing skip (do not triage or post).
SKIP_ENQUIRY_RE = re.compile(
    r"sharon\s+white|12\s+burgundy\s+dr(?:ive)?\b",
    re.I,
)

WEEKDAYS_ZH = "周一 周二 周三 周四 周五 周六 周日".split()


def melbourne_now() -> datetime:
    return datetime.now(MEL)


def format_day(d: date) -> str:
    return f"{d.month}月{d.day}日 {WEEKDAYS_ZH[d.weekday()]}"


def read_secret_text(name: str) -> str:
    p = SECRET_DIR / name
    return p.read_text(encoding="utf-8").strip()


def read_secret_json(name: str) -> Any:
    return json.loads(read_secret_text(name))


def load_state(name: str, default: Any) -> Any:
    p = STATE_DIR / name
    if not p.is_file():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_state(name: str, data: Any) -> None:
    if DRY_RUN:
        return
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    p = STATE_DIR / name
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(p)


def job_verbose() -> bool:
    return os.environ.get("OPENCLAW_JOB_VERBOSE", "").lower() in {"1", "true", "yes"}


def job_log(name: str, msg: str) -> None:
    """Write diagnostics without touching stderr (avoids Slack stdout:/stderr: wrappers)."""
    line = f"{name}: {msg}"
    if job_verbose() or DRY_RUN:
        print(line, file=os.sys.stderr)
        if not DRY_RUN:
            return
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        with (STATE_DIR / "job-errors.log").open("a", encoding="utf-8") as f:
            f.write(f"{melbourne_now().isoformat()} {line}\n")
    except Exception:
        pass


def emit(text: str | None) -> int:
    """Print Slack payload or NO_REPLY. In dry-run, always NO_REPLY to stdout
    (OpenClaw announce) and write the would-be message to stderr/log."""
    if DRY_RUN:
        shown = text if text and text != NO_REPLY else "(would not post / NO_REPLY)"
        print(shown, file=os.sys.stderr)
        print(NO_REPLY)
        return 0
    if not text:
        print(NO_REPLY)
        return 0
    print(text)
    return 0


def _http_json(url: str, *, method: str = "GET", headers: dict | None = None,
               payload: Any = None, timeout: int = 30) -> tuple[int, Any]:
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if payload is not None and "Content-Type" not in (headers or {}):
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw.decode()) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            body = json.loads(raw.decode()) if raw else {}
        except Exception:
            body = {"error": raw.decode(errors="replace")[:500]}
        return e.code, body


def google_access_token(which: str) -> str:
    """which is 'calendar' or 'gmail'."""
    client = read_secret_json("google_oauth_openclaw.json")
    inner = client.get("installed") or client.get("web") or client
    tok = read_secret_json(f"google_refresh_{which}.json")
    body = urllib.parse.urlencode({
        "client_id": inner["client_id"],
        "client_secret": inner["client_secret"],
        "refresh_token": tok["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    req = urllib.request.Request(
        inner.get("token_uri") or "https://oauth2.googleapis.com/token",
        data=body, method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        err = e.read().decode(errors="replace")[:300]
        raise RuntimeError(f"google token refresh failed HTTP {e.code}: {redact_secrets(err)}")
    at = data.get("access_token")
    if not at:
        raise RuntimeError("google token refresh returned no access_token")
    return at


def redact_secrets(s: str) -> str:
    s = re.sub(r"ya29\.[A-Za-z0-9._-]+", "[token]", s)
    s = re.sub(r"1//[A-Za-z0-9._-]+", "[token]", s)
    s = re.sub(r"GOCSPX-[A-Za-z0-9_-]+", "[secret]", s)
    s = re.sub(r"ntn_[A-Za-z0-9]+", "[token]", s)
    s = re.sub(r"xox[a-zA-Z]-[-A-Za-z0-9]+", "[token]", s)
    return s


def slack_bot_token() -> str:
    data = read_secret_json("slack.json")
    token = data.get("botToken") or data.get("bot_token")
    if not token:
        raise RuntimeError("slack bot token missing")
    return token


def slack_api(method: str, payload: dict | None = None, *, http: str = "POST") -> dict:
    token = slack_bot_token()
    code, body = _http_json(
        f"https://slack.com/api/{method}",
        method=http,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=utf-8",
        },
        payload=payload or {},
    )
    if not isinstance(body, dict):
        raise RuntimeError(f"slack {method} HTTP {code}: bad body")
    if not body.get("ok"):
        raise RuntimeError(f"slack {method}: {redact_secrets(str(body.get('error') or body))}")
    return body


def slack_post_text(channel_id: str, text: str) -> str:
    body = slack_api("chat.postMessage", {
        "channel": channel_id,
        "text": text,
        "unfurl_links": False,
        "unfurl_media": False,
    })
    return str(body.get("ts") or "")


def slack_post_blocks(channel_id: str, text: str, blocks: list[dict] | None = None,
                      attachments: list[dict] | None = None) -> str:
    """Post a Block Kit message. `text` is the push-notification / fallback preview.

    Optional `attachments` carry a status colour bar (used by #active-jobs).
    """
    payload: dict[str, Any] = {
        "channel": channel_id,
        "text": text,
        "unfurl_links": False,
        "unfurl_media": False,
    }
    if blocks:
        payload["blocks"] = blocks
    if attachments:
        payload["attachments"] = attachments
    body = slack_api("chat.postMessage", payload)
    return str(body.get("ts") or "")


def slack_update_blocks(channel_id: str, ts: str, text: str, blocks: list[dict]) -> str:
    """Edit a message we posted earlier (chat.update). Raises RuntimeError on Slack errors."""
    body = slack_api("chat.update", {
        "channel": channel_id,
        "ts": ts,
        "text": text,
        "blocks": blocks,
    })
    return str(body.get("ts") or ts)


def slack_announce_channel(*env_keys: str, default: str = "") -> str:
    for key in env_keys:
        val = (os.environ.get(key) or "").strip()
        if val:
            return val
    return (default or "").strip()


def brand_calendars() -> list[dict]:
    items = read_secret_json("google_calendar_list.json")
    out = []
    for c in items:
        summary = (c.get("summary") or "").strip()
        if summary.startswith("Emoro Building"):
            out.append({**c, "brand": "Emoro"})
        elif summary.startswith("Emporo Plumbing"):
            out.append({**c, "brand": "Emporo"})
    return out


def calendar_events(day: date) -> list[dict]:
    """Timed events on Emoro/Emporo calendars for the Melbourne calendar day."""
    start = datetime.combine(day, time.min, tzinfo=MEL)
    end = start + timedelta(days=1)
    at = google_access_token("calendar")
    events = []
    for cal in brand_calendars():
        params = urllib.parse.urlencode({
            "timeMin": start.isoformat(),
            "timeMax": end.isoformat(),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": 80,
        })
        cid = urllib.parse.quote(cal["id"], safe="")
        status, data = _http_json(
            f"https://www.googleapis.com/calendar/v3/calendars/{cid}/events?{params}",
            headers={"Authorization": f"Bearer {at}"},
            timeout=30,
        )
        if status != 200:
            raise RuntimeError(f"calendar list failed {status} {redact_secrets(str(data)[:200])}")
        for ev in data.get("items") or []:
            if ev.get("status") == "cancelled":
                continue
            ev["_brand"] = cal["brand"]
            ev["_calendar"] = cal["summary"]
            events.append(ev)
    events.sort(key=lambda e: event_start(e) or datetime.max.replace(tzinfo=MEL))
    return events


def event_start(ev: dict) -> datetime | None:
    return _parse_gcal_dt((ev.get("start") or {}))


def event_end(ev: dict) -> datetime | None:
    st = ev.get("end") or {}
    # All-day end is exclusive; we only use timed events for routing/conflicts.
    if "dateTime" not in st:
        return None
    return _parse_gcal_dt(st)


def _parse_gcal_dt(obj: dict) -> datetime | None:
    raw = obj.get("dateTime")
    if not raw:
        return None
    raw = raw.replace("Z", "+00:00")
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=MEL)
    return dt.astimezone(MEL)


def event_address(ev: dict) -> str:
    loc = (ev.get("location") or "").strip()
    if loc:
        return clean_address(loc)
    summary = (ev.get("summary") or "").strip()
    summary = re.sub(r"_Schedule Updated\s*$", "", summary, flags=re.I).strip()
    return clean_address(summary)


def clean_address(s: str) -> str:
    s = (s or "").strip()
    s = re.sub(r"\s+", " ", s)
    return s


def maps_dir_url(address: str) -> str:
    return "https://www.google.com/maps/dir/?api=1&destination=" + urllib.parse.quote_plus(address)


def maps_search_url(address: str) -> str:
    return "https://www.google.com/maps/search/?api=1&query=" + urllib.parse.quote_plus(address)


def slack_maps_link(address: str, *, directions: bool = False) -> str | None:
    addr = clean_address(address or "")
    if not addr:
        return None
    url = maps_dir_url(addr) if directions else maps_search_url(addr)
    return f"<{url}|📍地图>"


# Screenshot boilerplate written by Make / the Jobs app. Not part of the work description.
VERIFY_BOILERPLATE_RE = re.compile(
    r"[ \t]*Created by ORO Jobs from a screenshot - please verify[ \t]*",
    re.I,
)

# Australian state / territory names and abbreviations used at the end of an address.
_AU_STATE_RE = r"(?:VIC|NSW|QLD|SA|WA|TAS|NT|ACT|Victoria|New South Wales|Queensland|South Australia|Western Australia|Tasmania|Northern Territory|Australian Capital Territory)"


def short_address(address: str) -> str:
    """Address without state, postcode, or trailing 'Australia'."""
    s = clean_address(address or "")
    if not s:
        return ""
    s = re.sub(r",?\s*Australia\s*$", "", s, flags=re.I)
    s = re.sub(rf",?\s*{_AU_STATE_RE}\s*,?\s*\d{{4}}\s*$", "", s, flags=re.I)
    s = re.sub(rf",?\s*{_AU_STATE_RE}\s*$", "", s, flags=re.I)
    s = re.sub(r",?\s*\d{4}\s*$", "", s)
    return s.strip(" ,")


def slack_mrkdwn_escape(s: str) -> str:
    """Escape Slack mrkdwn special characters in plain text / link labels."""
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def slack_label_escape(s: str) -> str:
    return slack_mrkdwn_escape(s).replace("|", "/")


def format_au_phone(phone: str) -> tuple[str, str | None]:
    """Return (display, tel_href_or_None) for an Australian or other phone number."""
    raw = (phone or "").strip()
    if not raw:
        return "", None
    digits = re.sub(r"\D+", "", raw)
    local = ""
    tel = None
    if digits.startswith("61") and len(digits) >= 10:
        local = "0" + digits[2:]
        tel = "+" + digits
    elif digits.startswith("0") and len(digits) == 10:
        local = digits
        tel = "+61" + digits[1:]
    elif raw.startswith("+") and len(digits) >= 8:
        tel = "+" + digits
    if local and len(local) == 10 and local.startswith("04"):
        display = f"{local[:4]} {local[4:7]} {local[7:]}"
    elif local and len(local) == 10:
        display = f"{local[:2]} {local[2:6]} {local[6:]}"
    else:
        display = raw
    return display, tel


def slack_tel_link(phone: str) -> str | None:
    """Slack <tel:+61...|04xx xxx xxx> if we can build a tel href, else the display number."""
    display, tel = format_au_phone(phone)
    if not display:
        return None
    label = slack_label_escape(display)
    if tel:
        return f"<tel:{tel}|{label}>"
    return label


_PLACEHOLDER_NAME_RE = re.compile(r"^(?:unknown|unknow|vacant)\*?$", re.I)
# 0400 000 000, 0411 111 111, +61 400 000 000 — Notion placeholders so the row saves.
_PLACEHOLDER_PHONE_BODY_RE = re.compile(r"^(\d)\1{5,}$")
_NUMBERED_LINE_RE = re.compile(r"^(\s*)(\d+)\.(\s+|$)")


def is_placeholder_name(name: str) -> bool:
    raw = (name or "").strip()
    return bool(raw) and bool(_PLACEHOLDER_NAME_RE.fullmatch(raw))


def is_placeholder_phone(phone: str) -> bool:
    """True for all-same-digit numbers like 0400 000 000 or 0411 111 111."""
    raw = (phone or "").strip()
    if not raw:
        return False
    digits = re.sub(r"\D+", "", raw)
    if digits.startswith("61") and len(digits) >= 10:
        digits = "0" + digits[2:]
    if len(digits) < 8:
        return False
    body = digits[2:] if digits.startswith("0") and len(digits) >= 9 else digits
    return bool(_PLACEHOLDER_PHONE_BODY_RE.fullmatch(body))


def is_placeholder_tenant(name: str = "", phone: str = "") -> bool:
    """Hide name, phone and SMS when the Contacts row is a Notion placeholder."""
    return is_placeholder_name(name) or is_placeholder_phone(phone)


def slack_protect_list_lines(text: str) -> str:
    """Rewrite leading '1. ' so Slack mrkdwn does not start a numbered list
    (and does not continue numbering across the next job). Looks the same
    on the phone: uses U+FF0E FULLWIDTH FULL STOP."""
    if not text:
        return ""
    out: list[str] = []
    for ln in text.split("\n"):
        out.append(_NUMBERED_LINE_RE.sub(r"\1\2．\3", ln, count=1))
    return "\n".join(out)


def sms_first_name(name: str) -> str:
    """First word of a tenant name, or '' when missing or a placeholder."""
    raw = (name or "").strip()
    if not raw:
        return ""
    first = raw.split(None, 1)[0]
    if _PLACEHOLDER_NAME_RE.fullmatch(first):
        return ""
    return first


def sms_company_name(brand: str) -> str:
    return "Emporo Plumbing" if (brand or "") == "Emporo" else "Emoro Building"


def sms_place(address: str) -> str:
    """Street and suburb, title-cased, without state or postcode."""
    short = short_address(address) or ""
    return short.title() if short else ""


SMS_CHOOSER_BASE = "https://www.orosvc.com/sms"
# Statuses that must not get a Slack SMS button (PR #110).
NO_SMS_STATUSES = {
    "Draft",
    "Mark as Job Finish",
    "Complete",
    "Refund",
    "Overdued",
    "Cancelled",
    "Combined",
}
KEY_JOB_STATUSES = {
    "Quoting (Collect Key)",
    "Job Key Appointing",
    "In Progress (Collect Key)",
    "In Progress (Return Key)",
}


def is_no_sms_status(status: str | None) -> bool:
    st = (status or "").strip()
    if not st:
        return False
    if st in NO_SMS_STATUSES:
        return True
    return st.startswith("Invoicing")


def is_key_sms_job(item: dict) -> bool:
    """Vacant Collect Keys, or a collect/return-key status: no tenant SMS."""
    if item.get("vacant"):
        return True
    return (item.get("status") or "").strip() in KEY_JOB_STATUSES


def sms_to_param(phone: str) -> str | None:
    """Local 0xxxxxxxxx form for a valid 9-digit AU +61 number, else None."""
    display, tel = format_au_phone(phone)
    if not tel or not re.fullmatch(r"\+61\d{9}", tel):
        return None
    digits = re.sub(r"\D+", "", display or "")
    if digits.startswith("0") and len(digits) == 10:
        return digits
    return tel


def sms_chooser_url(*, status: str = "", name: str = "", addr: str = "",
                    brand: str = "", to: str = "", pm: str = "",
                    pmto: str = "", agency: str = "",
                    vacant: bool | None = None, job: str = "",
                    business: str = "") -> str | None:
    """https://www.orosvc.com/sms?... — omit empty params. Does not send."""
    if not to:
        return None
    params: list[tuple[str, str]] = []
    if job:
        params.append(("job", job))
    if business in ("emoro", "emporo"):
        params.append(("business", business))
    if status:
        params.append(("status", status))
    if name:
        params.append(("name", name))
    if addr:
        params.append(("addr", addr))
    if brand:
        params.append(("brand", brand))
    params.append(("to", to))
    if pm:
        params.append(("pm", pm))
    if pmto:
        params.append(("pmto", pmto))
    if agency:
        params.append(("agency", agency))
    if vacant is not None:
        params.append(("vacant", "1" if vacant else "0"))
    qs = urllib.parse.urlencode(params, quote_via=urllib.parse.quote)
    return SMS_CHOOSER_BASE + "?" + qs


def slack_sms_link(phone: str, *, status: str = "", name: str = "",
                   addr: str = "", brand: str = "", pm: str = "",
                   pmto: str = "", agency: str = "", vacant: bool = False,
                   job: str = "", business: str = "",
                   label: str = "💬短信") -> str | None:
    """Slack chooser <https://www.orosvc.com/sms?status=...&amp;to=...|label>."""
    to = sms_to_param(phone)
    if not to:
        return None
    url = sms_chooser_url(
        status=status, name=name, addr=addr, brand=brand, to=to,
        pm=pm, pmto=sms_to_param(pmto) or "", agency=agency, vacant=vacant,
        job=job, business=business,
    )
    if not url:
        return None
    # Slack mrkdwn treats &, <, > as markup; query separators must be &amp;.
    slack_url = url.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return f"<{slack_url}|{label}>"


def work_description_text(item: dict) -> str:
    """Full Job Description, minus screenshot boilerplate; not truncated."""
    raw = (item.get("description") or item.get("work") or "").strip()
    if not raw:
        return ""
    raw = VERIFY_BOILERPLATE_RE.sub("", raw)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in raw.splitlines()]
    lines = [ln for ln in lines if ln]
    return "\n".join(lines)


def relation_page_ids(prop: dict | None, *, page_id: str | None = None) -> list[str]:
    """IDs from a Notion relation property, following has_more pagination."""
    if not prop or prop.get("type") != "relation":
        return []
    ids = [x.get("id") for x in (prop.get("relation") or []) if x.get("id")]
    if not prop.get("has_more") or not page_id or not prop.get("id"):
        return ids
    initial = ids
    cursor = None
    # Re-read the full property; the page payload may already include the first page.
    ids = []
    seen: set[str] = set()
    while True:
        path = f"/pages/{page_id}/properties/{prop['id']}?page_size=100"
        if cursor:
            path += f"&start_cursor={urllib.parse.quote(cursor)}"
        try:
            data = notion_request(path, method="GET")
        except Exception:
            return ids or initial
        for x in data.get("results") or []:
            rid = (x.get("relation") or {}).get("id") or x.get("id")
            if rid and rid not in seen:
                seen.add(rid)
                ids.append(rid)
        if not data.get("has_more"):
            break
        cursor = data.get("next_cursor")
        if not cursor:
            break
    return ids


_CONTACT_CACHE: dict[str, dict | None] = {}
_CUSTOMER_CACHE: dict[str, dict | None] = {}


def load_customer(page_id: str) -> dict | None:
    """Read a Customer page: name, company (agency), phone. Cached. None if unreadable."""
    if page_id in _CUSTOMER_CACHE:
        return _CUSTOMER_CACHE[page_id]
    try:
        page = notion_request(f"/pages/{page_id}")
    except Exception as e:
        job_log("sms_link", "customer fetch failed: " + redact_secrets(str(e))[:200])
        _CUSTOMER_CACHE[page_id] = None
        return None
    props = page.get("properties") or {}
    name = ""
    for prop in props.values():
        if prop.get("type") == "title":
            name = (notion_plain(prop) or "").strip()
            break
    company = (notion_plain(props.get("Company")) or "").strip()
    phone = (notion_plain(props.get("Phone")) or "") or ""
    if isinstance(phone, list):
        phone = next((x for x in phone if x), "") or ""
    phone = str(phone).strip()
    customer = {"id": page_id, "name": name, "company": company, "phone": phone}
    _CUSTOMER_CACHE[page_id] = customer
    return customer


def customer_sms_fields(customer_ids: list[str], *, title_customer: str = "") -> dict:
    """pm_name, pm_phone, agency from the first linked Customer page."""
    cust = None
    for cid in customer_ids or []:
        if not cid:
            continue
        cust = load_customer(cid)
        if cust:
            break
    pm_name = (cust.get("name") if cust else "") or ""
    pm_phone = (cust.get("phone") if cust else "") or ""
    agency = (cust.get("company") if cust else "") or ""
    if not agency:
        agency = (title_customer or "").strip()
    return {"pm_name": pm_name, "pm_phone": pm_phone, "agency": agency}


def load_contact(page_id: str) -> dict | None:
    """Read a Contacts page: name, phone, Select (Tenant/Owner). Cached. None if unreadable."""
    if page_id in _CONTACT_CACHE:
        return _CONTACT_CACHE[page_id]
    try:
        page = notion_request(f"/pages/{page_id}")
    except Exception as e:
        job_log("active_jobs", "contact fetch failed: " + redact_secrets(str(e))[:200])
        _CONTACT_CACHE[page_id] = None
        return None
    props = page.get("properties") or {}
    name = (notion_plain(props.get("Name")) or "").strip()
    phone = (notion_plain(props.get("Phone")) or "") or ""
    if isinstance(phone, list):
        phone = next((x for x in phone if x), "") or ""
    phone = str(phone).strip()
    select = notion_plain(props.get("Select"))
    contact = {"id": page_id, "name": name, "phone": phone, "select": (select or "").strip()}
    _CONTACT_CACHE[page_id] = contact
    return contact


def is_temporary_contact(person: dict | None) -> bool:
    """role='other' on the own database, or Notion Select Other. Not a tenant."""
    person = person or {}
    role = str(person.get("role") or person.get("select") or "").strip().lower()
    return role in {"other", "temporary", "temporary contact"}


def rank_slack_people(people: list[dict] | None) -> list[dict]:
    """Temporary contacts first. Tenant and owner stay underneath, in their original order."""
    rows = list(people or [])
    temporary = [person for person in rows if is_temporary_contact(person)]
    rest = [person for person in rows if not is_temporary_contact(person)]
    return temporary + rest


def tenants_from_contact_ids(contact_ids: list[str]) -> list[dict]:
    """Job.Contacts only. Keep Tenant (or unset Select) and temporary contacts; never Owner."""
    out: list[dict] = []
    seen: set[str] = set()
    for cid in contact_ids or []:
        if not cid or cid in seen:
            continue
        seen.add(cid)
        c = load_contact(cid)
        if not c:
            continue
        role = (c.get("select") or "").strip()
        if role == "Owner":
            continue
        if not c.get("name") and not c.get("phone"):
            continue
        out.append(c)
    return rank_slack_people(out)


def visible_tenants(item: dict) -> list[dict]:
    """People to show on a job card: temporary contacts first, then tenants. Placeholders stay hidden."""
    out: list[dict] = []
    for t in item.get("tenants") or []:
        raw_name = (t.get("name") or "").strip()
        phone_raw = (t.get("phone") or "").strip()
        if is_placeholder_tenant(raw_name, phone_raw):
            continue
        if not raw_name and not phone_raw:
            continue
        out.append(t)
    return rank_slack_people(out)


def _job_sms_context(item: dict) -> dict:
    status = (item.get("status") or "").strip()
    return {
        "status": status,
        "vacant": bool(item.get("vacant")),
        "no_sms": is_no_sms_status(status),
        "key_job": is_key_sms_job(item),
        "place": sms_place(item.get("address") or ""),
        "company": sms_company_name(item.get("brand") or ""),
        "pm_name": sms_first_name(item.get("pm_name") or ""),
        "pm_phone": (item.get("pm_phone") or "").strip(),
        "agency": (item.get("agency") or "").strip(),
        "job": str(item.get("id") or "").strip(),
        "business": "emporo" if "emporo" in str(item.get("brand") or "").strip().lower() else "emoro" if str(item.get("brand") or "").strip() else "",
    }


def _tenant_contact_bits(t: dict, ctx: dict, *, include_sms: bool) -> list[str]:
    raw_name = (t.get("name") or "").strip()
    phone_raw = t.get("phone") or ""
    bits: list[str] = []
    if is_temporary_contact(t):
        note = str(t.get("note") or "").strip()
        label = "临时"
        if note:
            label = f"{label} {slack_mrkdwn_escape(note)}"
        bits.append(label)
    if raw_name:
        bits.append(slack_mrkdwn_escape(raw_name))
    phone_bit = slack_tel_link(phone_raw)
    if phone_bit:
        bits.append(phone_bit)
    if include_sms and not ctx["no_sms"] and not ctx["key_job"]:
        sms_bit = slack_sms_link(
            phone_raw,
            status=ctx["status"],
            name=sms_first_name(raw_name),
            addr=ctx["place"],
            brand=ctx["company"],
            pm=ctx["pm_name"],
            pmto=ctx["pm_phone"],
            agency=ctx["agency"],
            vacant=ctx["vacant"],
            job=ctx["job"],
            business=ctx["business"],
        )
        if sms_bit:
            bits.append(sms_bit)
    return bits


def _agency_sms_bit(ctx: dict) -> str | None:
    if ctx["no_sms"] or not ctx["key_job"] or is_placeholder_phone(ctx["pm_phone"]):
        return None
    return slack_sms_link(
        ctx["pm_phone"],
        status=ctx["status"],
        addr=ctx["place"],
        brand=ctx["company"],
        pm=ctx["pm_name"],
        pmto=ctx["pm_phone"],
        agency=ctx["agency"],
        vacant=ctx["vacant"],
        job=ctx["job"],
        business=ctx["business"],
        label="💬中介",
    )


def brand_dot(brand: str | None) -> str:
    """🟠 / 🔵 from the company tag, or a neutral dot for anything else."""
    tag = BRAND_TAG.get(brand or "Emoro") or ""
    return tag.split()[0] if tag else "⚪"


def job_marker(item: dict, index: int) -> str:
    """Leading '🟠 1 ·' / '🔵 1 ·' so each job is easy to scan on a phone."""
    return f"{brand_dot(item.get('brand') or 'Emoro')} {index} · "


def quote_work_lines(work: str) -> list[str]:
    """Slack blockquote ('> ') so the description clearly belongs to the job above."""
    if not work:
        return []
    out: list[str] = []
    for ln in work.split("\n"):
        if ln.startswith(">"):
            out.append(ln)
        else:
            out.append("> " + ln)
    return out


def format_active_job_lines(item: dict, *, status_note: str | None = None,
                            line1_prefix: str | None = None,
                            maps_directions: bool = False,
                            index: int | None = None,
                            include_work: bool = True) -> list[str]:
    """Job card: optional '🟠 1 ·' marker, maps-linked address, contacts, quoted work.

    Placeholder tenants (Unknown / 0400 000 000 and similar) are omitted entirely.
    Numbered description lines are protected so Slack does not auto-list them.
    """
    if item.get("migrationHold"):
        return [f"• {slack_label_escape(short_address(item.get('address') or '') or '(job)')} · ⚠ Migration review required; do not act on this card"]
    addr = (item.get("address") or "").strip()
    short = short_address(addr) or addr
    if short:
        url = maps_dir_url(addr or short) if maps_directions else maps_search_url(addr or short)
        addr_bit = f"<{url}|{slack_label_escape(short)}>"
    else:
        addr_bit = "（无地址）"
    if index is not None:
        addr_line = f"{job_marker(item, index)}{addr_bit}"
    elif line1_prefix:
        addr_line = f"• {line1_prefix}  {addr_bit}"
    else:
        addr_line = f"• {addr_bit}"
    if status_note:
        addr_line = f"{addr_line}  ·  _{slack_mrkdwn_escape(status_note)}_"
    lines = [addr_line]
    ctx = _job_sms_context(item)
    for t in visible_tenants(item):
        bits = _tenant_contact_bits(t, ctx, include_sms=True)
        if bits:
            lines.append("  ·  ".join(bits))
    agency_bit = _agency_sms_bit(ctx)
    if agency_bit:
        lines.append(agency_bit)
    if include_work:
        work = slack_protect_list_lines(work_description_text(item))
        if work:
            lines.extend(quote_work_lines(work))
    return lines


def parse_job_title(title: str) -> dict:
    """Job titles look like Customer_Address_Description."""
    title = (title or "").strip()
    parts = [p.strip() for p in title.split("_") if p.strip()]
    if len(parts) >= 3:
        return {"customer": parts[0], "address": clean_address(parts[1]), "work": " / ".join(parts[2:])}
    if len(parts) == 2:
        # Could be Customer_Address or Address_work
        return {"customer": parts[0], "address": clean_address(parts[1]), "work": ""}
    return {"customer": "", "address": clean_address(title), "work": ""}


def notion_plain(prop: dict | None) -> Any:
    if not prop:
        return None
    t = prop.get("type")
    v = prop.get(t)
    if t in ("title", "rich_text"):
        return "".join(x.get("plain_text", "") for x in (v or []))
    if t == "select":
        return (v or {}).get("name") if v else None
    if t == "url":
        return v
    if t == "phone_number":
        return v
    if t == "email":
        return v
    if t == "date":
        return v
    if t == "checkbox":
        return v
    if t == "rollup":
        if not v:
            return None
        rt = v.get("type")
        if rt == "array":
            return [notion_plain({"type": it.get("type"), it.get("type"): it.get(it.get("type"))})
                    for it in (v.get("array") or [])]
        return v.get(rt)
    if t == "relation":
        return [x.get("id") for x in (v or [])]
    return None


def notion_request(path: str, payload: Any = None, method: str | None = None) -> Any:
    token = read_secret_text("notion_token")
    url = "https://api.notion.com/v1" + path
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        url, data=data, method=method or ("POST" if data else "GET"),
        headers={
            "Authorization": f"Bearer {token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"notion {path} HTTP {e.code}: {redact_secrets(e.read().decode(errors='replace')[:300])}")


# --- 7 December 2026 cutoff (own database) ---------------------------------
# Jobs created after 2026-12-07 Melbourne, and native own-database jobs, are read
# from GET /api/platform/cutoff-jobs (source "own"). Older jobs stay on Notion.
# Notion is only asked for jobs created before 8 December 2026 Melbourne, so no
# post-cutoff job is read from Notion. If the own-database list cannot be read,
# the failure is logged and the run stops without posting (exit 0, NO_REPLY), so
# the previous Slack job lists stay as they are instead of being replaced by a
# list that is missing the post-7-Dec jobs.
CUTOFF_JOBS_URL = "https://www.orosvc.com/api/platform/cutoff-jobs"
CUTOFF_NEXT_DAY_UTC = "2026-12-07T13:00:00.000Z"  # 2026-12-08 00:00 Australia/Melbourne (AEDT)
_OWN_TENANTS: dict[str, list[dict]] = {}
_OWN_JOB_IDS: set[str] = set()


def _id_key(value: Any) -> str:
    return str(value or "").replace("-", "").lower()


def fetch_cutoff_snapshot() -> tuple[list[dict], bool]:
    secret = read_secret_text("cron_secret")
    req = urllib.request.Request(
        CUTOFF_JOBS_URL,
        headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"cutoff-jobs HTTP {e.code}")
    if not isinstance(data, dict) or not data.get("ok"):
        raise RuntimeError("cutoff-jobs did not return ok")
    jobs = data.get("jobs")
    if not isinstance(jobs, list) or any(not isinstance(j, dict) for j in jobs):
        raise RuntimeError("cutoff-jobs invalid list")
    marker = data.get("authoritySnapshot")
    latch_file = "n2-authority-snapshot.json"
    latch_exists = (STATE_DIR / latch_file).exists()
    if latch_exists and load_state(latch_file, None) != {"version": "n2-v1"}:
        raise RuntimeError("cutoff-jobs authority latch invalid")
    if marker is None:
        if latch_exists:
            raise RuntimeError("cutoff-jobs authority snapshot cannot downgrade")
        if any("authorityAliases" in j or j.get("migrationHold") for j in jobs):
            raise RuntimeError("cutoff-jobs missing authority snapshot marker")
        return jobs, False
    if marker != "n2-v1":
        raise RuntimeError("cutoff-jobs unsupported authority snapshot")
    seen = set()
    for j in jobs:
        aliases = j.get("authorityAliases")
        if (not isinstance(aliases, list) or j.get("source") not in ("own", "notion")
                or str(j.get("brand") or "").lower() not in ("emoro", "emporo")
                or ("migrationHold" in j and not isinstance(j["migrationHold"], bool))):
            raise RuntimeError("cutoff-jobs invalid authority row")
        for raw in [j.get("id"), *aliases]:
            key = _id_key(raw)
            if not re.fullmatch(r"[0-9a-f]{32}", key) or key in seen:
                raise RuntimeError("cutoff-jobs duplicate or invalid authority identity")
            seen.add(key)
    if not latch_exists and not DRY_RUN:
        # All five independent tasks can discover the snapshot simultaneously.
        # Atomic unique temp files avoid a shared .tmp collision between them.
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(dir=STATE_DIR, prefix=".n2-authority-", delete=False, mode="w", encoding="utf-8") as f:
                tmp = Path(f.name)
                json.dump({"version": "n2-v1"}, f)
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(STATE_DIR / latch_file)
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)
    return jobs, True


def fetch_cutoff_jobs() -> list[dict]:
    return fetch_cutoff_snapshot()[0]


def _brand_label(brand: Any) -> str:
    b = str(brand or "").strip().lower()
    if b == "emporo":
        return "Emporo"
    if b == "emoro":
        return "Emoro"
    return str(brand or "Emoro")


def _own_description(text: Any) -> str:
    """Own-database descriptions lost their line breaks; put numbered items back on separate lines."""
    raw = str(text or "").strip()
    if not raw or "\n" in raw:
        return raw
    if not re.match(r"^\d{1,2}[.\uFF0E\u3001)]\s", raw):
        return raw
    return re.sub(r"\s+(?=\d{1,2}[.\uFF0E\u3001)]\s)", "\n", raw)


def _people_from_endpoint(job: dict) -> list[dict]:
    """People of an own-database job, from the endpoint only (contacts, else tenants).

    Temporary contacts (role other) stay in this list and rank first. Owners stay out.
    The same phone is kept once, so Call/SMS lines are not duplicated.
    """
    people = list(job.get("contacts") or []) or list(job.get("tenants") or [])
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for c in people:
        role = (c.get("role") or "").strip()
        if role.lower() == "owner":
            continue
        name = (c.get("name") or "").strip()
        phone = str(c.get("phone") or "").strip()
        note = str(c.get("note") or "").strip()
        if not name and not phone:
            continue
        key = (name.lower(), re.sub(r"\D", "", phone))
        if key in seen:
            continue
        seen.add(key)
        out.append({
            "id": c.get("id") or "",
            "name": name,
            "phone": phone,
            "select": role or "tenant",
            "role": role or "tenant",
            "note": note,
        })
    return rank_slack_people(out)


def _own_job_to_common(job: dict) -> dict:
    """Map an own-database job from the cutoff endpoint to the iter_notion_jobs shape."""
    title = job.get("title") or ""
    parsed = parse_job_title(title)
    people = _people_from_endpoint(job)
    _OWN_TENANTS[_id_key(job.get("id"))] = people
    permanent = [person for person in people if not is_temporary_contact(person)]
    first = permanent[0] if permanent else {}
    desc = _own_description(job.get("description"))
    return {
        "brand": _brand_label(job.get("brand")),
        "id": job.get("id"),
        "url": job.get("url"),
        "title": title,
        "status": (job.get("status") or "").strip() or None,
        "customer": parsed["customer"],
        "address": clean_address(job.get("address") or parsed["address"]),
        "work": parsed["work"] or desc,
        "description": desc,
        "phone": job.get("phone") or first.get("phone") or None,
        "tenant": job.get("tenant") or first.get("name") or None,
        "contact_ids": [],
        "address_link": job.get("address_link") or None,
        "cal_id": (job.get("cal_id") or "").strip(),
        "scheduled": job.get("scheduled"),
        "vacant": bool(job.get("vacant")),
        "pm_name": job.get("pm_name") or "",
        "pm_phone": job.get("pm_phone") or "",
        "agency": job.get("agency") or parsed["customer"],
        "_source": "own",
        "_created": job.get("createdAt") or "",
        "_native": bool(job.get("native")),
        "migrationHold": bool(job.get("migrationHold")),
        "authorityAliases": list(job.get("authorityAliases") or []),
        "_authority_source": job.get("source"),
    }


def iter_notion_jobs_before_cutoff() -> list[dict]:
    """Notion jobs created before 8 December 2026 Melbourne (the jobs that stay on Notion)."""
    jobs = []
    for brand, sid in NOTION_JOBS.items():
        cursor = None
        while True:
            payload: dict[str, Any] = {
                "page_size": 100,
                "filter": {"timestamp": "created_time", "created_time": {"before": CUTOFF_NEXT_DAY_UTC}},
            }
            if cursor:
                payload["start_cursor"] = cursor
            data = notion_request(f"/data_sources/{sid}/query", payload)
            for page in data.get("results") or []:
                job = _notion_page_to_job(brand, page)
                if job is not None:
                    jobs.append(job)
            if not data.get("has_more"):
                break
            cursor = data.get("next_cursor")
    return jobs


def stop_without_posting() -> None:
    """End this run silently: print NO_REPLY for the cron announce and exit 0.

    Exit 0 on purpose: a non-zero exit marks the cron run as failed, and repeated
    failures can trigger OpenClaw's failure alert. Nothing is posted or updated.
    """
    print(NO_REPLY, flush=True)
    raise SystemExit(0)


def iter_cutoff_jobs() -> list[dict]:
    """Jobs for the Slack lists: older jobs from Notion, post-7-Dec and native jobs from the own database."""
    global _OWN_JOB_IDS
    try:
        listed, authoritative = fetch_cutoff_snapshot()
        if authoritative:
            # The server has validated full pagination, brand and ownership for
            # both sources. A second Notion query can reintroduce stale aliases.
            _OWN_JOB_IDS = {_id_key(j.get("id")) for j in listed if j.get("source") == "own"}
            return [_own_job_to_common(j) for j in listed]
        own: list[dict] | None = [j for j in listed if j.get("source") == "own"]
    except Exception as e:
        job_log("cutoff_jobs", "own-database job list unavailable; this run stops without posting and the previous Slack lists are kept: " + redact_secrets(str(e))[:200])
        stop_without_posting()
    own_ids = {_id_key(j.get("id")) for j in (own or [])}
    merged = [j for j in iter_notion_jobs_before_cutoff() if _id_key(j.get("id")) not in own_ids]
    for j in own or []:
        merged.append(_own_job_to_common(j))
    _OWN_JOB_IDS = own_ids
    return merged


def own_job_ids() -> set[str]:
    return set(_OWN_JOB_IDS)


def tenants_for_job(job: dict | None) -> list[dict]:
    """Tenants shown on a job card. Own-database jobs use only the endpoint's tenant list."""
    job = job or {}
    if job.get("migrationHold"):
        return []
    if job.get("_source") == "own":
        return [dict(t) for t in _OWN_TENANTS.get(_id_key(job.get("id")), [])]
    return tenants_from_contact_ids(job.get("contact_ids") or [])


def _notion_page_to_job(brand: str, page: dict) -> dict | None:
    """One Notion job page in the shared job shape."""
    props = page.get("properties") or {}
    title = notion_plain(props.get("Job")) or ""
    parsed = parse_job_title(title)
    addr_roll = notion_plain(props.get("Property Address (rollup)")) or notion_plain(props.get("Address Rollup"))
    if isinstance(addr_roll, list):
        addr_roll = next((x for x in addr_roll if x), None)
    tenant = notion_plain(props.get("Tenant Name (rollup)"))
    if isinstance(tenant, list):
        tenant = next((x for x in tenant if x), None)
    contact_ids = relation_page_ids(props.get("Contacts"), page_id=page.get("id"))
    customer_ids = relation_page_ids(props.get("Customer"), page_id=page.get("id"))
    sms_cust = customer_sms_fields(customer_ids, title_customer=parsed["customer"])
    return {
        "brand": brand,
        "id": page.get("id"),
        "url": page.get("url"),
        "title": title,
        "status": notion_plain(props.get("Status")),
        "customer": parsed["customer"],
        "address": clean_address(addr_roll or parsed["address"]),
        "work": parsed["work"] or (notion_plain(props.get("Job Description")) or "").strip(),
        "description": (notion_plain(props.get("Job Description")) or "").strip(),
        "phone": notion_plain(props.get("Contact Phone")),
        "tenant": tenant,
        "contact_ids": contact_ids,
        "address_link": notion_plain(props.get("Address Link")),
        "cal_id": (notion_plain(props.get("Google Calendar Event ID")) or "").strip(),
        "scheduled": notion_plain(props.get("Scheduled Date")),
        "vacant": bool(notion_plain(props.get("Vacant Collect Keys"))),
        "pm_name": sms_cust["pm_name"],
        "pm_phone": sms_cust["pm_phone"],
        "agency": sms_cust["agency"],
    }


def iter_notion_jobs() -> list[dict]:
    jobs = []
    for brand, sid in NOTION_JOBS.items():
        cursor = None
        while True:
            payload: dict[str, Any] = {"page_size": 100}
            if cursor:
                payload["start_cursor"] = cursor
            data = notion_request(f"/data_sources/{sid}/query", payload)
            for page in data.get("results") or []:
                job = _notion_page_to_job(brand, page)
                if job is not None:
                    jobs.append(job)
            if not data.get("has_more"):
                break
            cursor = data.get("next_cursor")
    return jobs


def _norm(s: str) -> str:
    s = (s or "").lower()
    s = s.replace("street", "st").replace("avenue", "ave").replace("drive", "dr")
    s = s.replace("road", "rd").replace("terrace", "tce").replace("place", "pl")
    s = s.replace("vic,", "").replace("australia", "")
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def match_job(ev: dict, jobs: list[dict]) -> dict | None:
    eid = ev.get("id") or ""
    for j in jobs:
        cid = j.get("cal_id") or ""
        if cid and (cid == eid or cid.startswith(eid) or eid.startswith(cid.split("@")[0])):
            return j
    addr = _norm(event_address(ev))
    if not addr or len(addr) < 8:
        return None
    hits = [j for j in jobs if _norm(j.get("address") or "") and (
        addr in _norm(j.get("address") or "") or _norm(j.get("address") or "") in addr
        or addr in _norm(j.get("title") or "")
    )]
    if len(hits) == 1:
        return hits[0]
    brand = ev.get("_brand")
    branded = [j for j in hits if j.get("brand") == brand]
    if len(branded) == 1:
        return branded[0]
    return branded[0] if branded else (hits[0] if hits else None)


def is_test_job(job: dict | None, ev: dict | None = None) -> bool:
    text = " ".join(filter(None, [
        (job or {}).get("title"),
        (job or {}).get("customer"),
        (ev or {}).get("summary"),
    ]))
    return bool(re.search(r"(?<![A-Za-z0-9])TEST(?![A-Za-z0-9])", text)) or (job or {}).get("customer", "").strip().upper() == "TEST"


def scheduled_on(job: dict, day: date) -> datetime | None:
    sd = job.get("scheduled") or {}
    raw = sd.get("start") if isinstance(sd, dict) else None
    if not raw:
        return None
    if len(raw) == 10:
        d = date.fromisoformat(raw)
        return datetime.combine(d, time(9, 0), tzinfo=MEL) if d == day else None
    raw = raw.replace("Z", "+00:00")
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=MEL)
    dt = dt.astimezone(MEL)
    return dt if dt.date() == day else None


def build_stops(day: date, jobs: list[dict] | None = None) -> list[dict]:
    jobs = jobs if jobs is not None else iter_cutoff_jobs()
    events = calendar_events(day)
    used_job_ids = set()
    stops = []
    for ev in events:
        if ev.get("start", {}).get("date") and not ev.get("start", {}).get("dateTime"):
            continue  # all-day
        job = match_job(ev, jobs)
        if is_test_job(job, ev):
            continue
        if job:
            used_job_ids.add(job["id"])
        addr = (job or {}).get("address") or event_address(ev)
        if not addr:
            addr = (ev.get("summary") or "").strip()
        stops.append({
            "source": "calendar",
            "migrationHold": bool((job or {}).get("migrationHold")),
            "brand": ev.get("_brand") or (job or {}).get("brand") or "Emoro",
            "start": event_start(ev),
            "end": event_end(ev),
            "address": addr,
            "maps": maps_dir_url(addr) if addr else None,
            "tenants": tenants_for_job(job),
            "customer": (job or {}).get("customer"),
            "vacant": bool((job or {}).get("vacant")),
            "pm_name": (job or {}).get("pm_name") or "",
            "pm_phone": (job or {}).get("pm_phone") or "",
            "agency": (job or {}).get("agency") or "",
            "work": (job or {}).get("work") or (job or {}).get("description"),
            "description": (job or {}).get("description") or (job or {}).get("work") or "",
            "status": (job or {}).get("status"),
            "missing_end": event_end(ev) is None,
            "event_summary": ev.get("summary"),
        })
    for job in jobs:
        if job["id"] in used_job_ids:
            continue
        if is_test_job(job):
            continue
        st = job.get("status") or ""
        if st in SKIP_STATUSES_NOTION_ONLY or st.startswith("Invoicing"):
            continue
        start = scheduled_on(job, day)
        if not start:
            continue
        end = None
        sd = job.get("scheduled") or {}
        if isinstance(sd, dict) and sd.get("end"):
            raw = sd["end"].replace("Z", "+00:00")
            end = datetime.fromisoformat(raw)
            if end.tzinfo is None:
                end = end.replace(tzinfo=MEL)
            end = end.astimezone(MEL)
        addr = job.get("address") or ""
        stops.append({
            "source": "notion",
            "migrationHold": bool(job.get("migrationHold")),
            "brand": job["brand"],
            "start": start,
            "end": end,
            "address": addr,
            "maps": maps_dir_url(addr) if addr else None,
            "tenants": tenants_for_job(job),
            "customer": job.get("customer"),
            "vacant": bool(job.get("vacant")),
            "pm_name": job.get("pm_name") or "",
            "pm_phone": job.get("pm_phone") or "",
            "agency": job.get("agency") or "",
            "work": job.get("work") or job.get("description"),
            "description": job.get("description") or job.get("work") or "",
            "status": job.get("status"),
            "missing_end": end is None,
            "event_summary": None,
        })
    stops.sort(key=lambda s: s["start"] or datetime.max.replace(tzinfo=MEL))
    return stops


def fmt_hhmm(dt: datetime | None) -> str:
    if not dt:
        return "?"
    return dt.astimezone(MEL).strftime("%H:%M")


def format_route_message(day: date, stops: list[dict]) -> str | None:
    if not stops:
        return None
    lines = [f"*In Progress · {format_day(day)}*", ""]
    for s in stops:
        start = fmt_hhmm(s.get("start"))
        end = fmt_hhmm(s.get("end")) if s.get("end") else "?"
        tag = BRAND_SECTION.get(s["brand"], BRAND_TAG.get(s["brand"], s["brand"]))
        prefix = f"*{start}–{end}*  {tag}"
        notes = []
        if s.get("source") == "notion" and not s.get("event_summary"):
            notes.append("仅 Notion，未上日历")
        if s.get("missing_end"):
            notes.append("缺结束时间")
        note = " · ".join(notes) if notes else None
        lines.extend(format_active_job_lines(
            s, status_note=note, line1_prefix=prefix, maps_directions=True,
        ))
    return "\n".join(lines).strip()



def route_stop_card(stop: dict) -> dict:
    """One visit as a shared job card: company dot + bold time, address, tenant, work."""
    start = fmt_hhmm(stop.get("start"))
    end = fmt_hhmm(stop.get("end")) if stop.get("end") else "?"
    notes = []
    if stop.get("source") == "notion" and not stop.get("event_summary"):
        notes.append("仅 Notion，未上日历")
    if stop.get("missing_end"):
        notes.append("缺结束时间")
    return _section_block(format_job_section_mrkdwn(
        stop, status_note=" · ".join(notes) or None,
        maps_directions=True, key_line=f"{start}–{end}",
    ))


def build_route_payload(day: date, stops: list[dict], updated: str | None = None) -> dict:
    """Block Kit body for the single daily #in-progress post (edited in place)."""
    title = f"🗓 今日行程 · {format_day(day)}"
    n = len(stops or [])
    if not n:
        return {
            "text": f"今日行程 · {format_day(day)} · 今天没有排程工单",
            "blocks": [_header_block(title), _section_block("今天没有排程工单。")],
        }
    sub = f"{n} 单" + (f" · updated {updated}" if updated else "")
    head = [_header_block(title), _context_block(sub), _divider_block()]
    cards = [route_stop_card(s) for s in stops]
    hidden = 0

    def assemble(cs: list[dict], seps: bool) -> list[dict]:
        out = list(head)
        for i, c in enumerate(cs):
            if i and seps:
                out.append(_divider_block())
            out.append(c)
        return out

    def fits(bl: list[dict], extra: int = 0) -> bool:
        return len(bl) + extra <= SLACK_BLOCKS_LIMIT and _blocks_payload_fit(bl)

    seps = True
    blocks = assemble(cards, seps)
    if not fits(blocks):
        seps = False
        blocks = assemble(cards, seps)
    if not fits(blocks):
        while cards and not fits(blocks, 1):
            cards = cards[:-1]
            hidden += 1
            blocks = assemble(cards, seps)
    if hidden:
        blocks.append(_context_block(f"…另有 {hidden} 单未显示"))
    return {"text": f"今日行程 · {format_day(day)} · {n} 单", "blocks": blocks}


# Approved display order for #待联系租客. Any other Contacting* status is appended after these.
CONTACTING_TENANT_STATUS_ORDER = [
    "Contacting Tenant 0",
    "Contacting Tenant 1",
    "Contacting Tenant 2",
    "Contacting Tenant 3 Cc PM",
    "Contacting Tenant (Waiting)",
]


def is_contacting_tenant_status(status: str | None) -> bool:
    st = (status or "").strip()
    if not st:
        return False
    if st in CONTACTING_TENANT_STATUS_ORDER:
        return True
    return st.startswith("Contacting")


def contacting_tenant_jobs(jobs: list[dict] | None = None) -> list[dict]:
    jobs = jobs if jobs is not None else iter_cutoff_jobs()
    out = []
    for job in jobs:
        if is_test_job(job):
            continue
        if not is_contacting_tenant_status(job.get("status")):
            continue
        addr = job.get("address") or ""
        out.append({
            "brand": job.get("brand") or "Emoro",
            "migrationHold": bool(job.get("migrationHold")),
            "address": addr,
            "maps": maps_search_url(addr) if addr else None,
            "tenants": tenants_for_job(job),
            "customer": job.get("customer"),
            "vacant": bool(job.get("vacant")),
            "pm_name": job.get("pm_name") or "",
            "pm_phone": job.get("pm_phone") or "",
            "agency": job.get("agency") or "",
            "work": job.get("work") or job.get("description"),
            "description": job.get("description") or job.get("work") or "",
            "status": (job.get("status") or "").strip(),
        })
    return out


def group_contacting_tenant_jobs(items: list[dict]) -> list[tuple[str, list[dict]]]:
    buckets: dict[str, list[dict]] = {}
    for item in items:
        st = (item.get("status") or "").strip() or "Contacting"
        buckets.setdefault(st, []).append(item)
    for st in buckets:
        buckets[st].sort(key=lambda j: (j.get("brand") or "", j.get("address") or "", j.get("customer") or ""))
    groups: list[tuple[str, list[dict]]] = []
    seen: set[str] = set()
    for st in CONTACTING_TENANT_STATUS_ORDER:
        if st in buckets:
            groups.append((st, buckets[st]))
            seen.add(st)
    for st in sorted(k for k in buckets if k not in seen):
        groups.append((st, buckets[st]))
    return groups


def format_job_card_lines(item: dict, index: int, *, maps_directions: bool = False,
                          status_note: str | None = None, include_brand: bool = True) -> list[str]:
    """Shared Slack lines for one job: brand, address + 📍地图, tenant, work."""
    addr = (item.get("address") or "").strip()
    link = slack_maps_link(addr, directions=maps_directions) if addr else None
    addr_line = f"{addr}  {link}" if addr and link else addr
    note = f"_{status_note}_" if status_note else ""
    lines: list[str] = []
    if include_brand:
        tag = BRAND_TAG.get(item.get("brand") or "", item.get("brand") or "")
        head = f"{index}. {tag}" if tag else f"{index}."
        if note:
            head = f"{head}  {note}"
        lines.append(head)
        if addr_line:
            lines.append(addr_line)
    elif note:
        lines.append(f"{index}. {note}")
        if addr_line:
            lines.append(addr_line)
    elif addr_line:
        lines.append(f"{index}. {addr_line}")
    else:
        lines.append(f"{index}.")
    contact_bits = []
    if item.get("tenant"):
        contact_bits.append(str(item["tenant"]))
    elif item.get("customer"):
        contact_bits.append(str(item["customer"]))
    if item.get("phone"):
        contact_bits.append(str(item["phone"]))
    if contact_bits:
        lines.append("租客/联系人：" + "  ".join(contact_bits))
    work = (item.get("work") or "").strip()
    if work:
        one = re.sub(r"\s+", " ", work)[:160]
        lines.append(f"工作：{one}")
    return lines


def items_by_company(items: list[dict]) -> list[tuple[str, list[dict]]]:
    """Group items Emoro first, then Emporo. Omit empty companies."""
    buckets: dict[str, list[dict]] = {b: [] for b in BRAND_ORDER}
    other: dict[str, list[dict]] = {}
    for item in items:
        brand = item.get("brand") or "Emoro"
        if brand in buckets:
            buckets[brand].append(item)
        else:
            other.setdefault(brand, []).append(item)
    out = [(b, buckets[b]) for b in BRAND_ORDER if buckets[b]]
    for brand in sorted(other):
        out.append((brand, other[brand]))
    return out


def company_section_title(brand: str) -> str:
    return BRAND_SECTION.get(brand, BRAND_TAG.get(brand, brand))


def format_contact_tenants_message(day: date, items: list[dict]) -> str | None:
    if not items:
        return None
    lines = [f"*Contacting Tenant · {format_day(day)}*", ""]
    any_section = False
    for brand, company_items in items_by_company(items):
        groups = group_contacting_tenant_jobs(company_items)
        if not groups:
            continue
        any_section = True
        lines.append(f"*{company_section_title(brand)}*")
        lines.append("")
        n = 0
        for name, group in groups:
            lines.append(f"*{status_heading_text(name, len(group))}*")
            for s in group:
                n += 1
                if n > 1:
                    lines.append("")
                lines.extend(format_active_job_lines(s, maps_directions=False, index=n))
            lines.append("")
    if not any_section:
        return None
    return "\n".join(lines).strip()


# Digest groups for #在跑工单, in the approved display order.
# "prefix" matches the exact label and any status starting with that label.
ACTIVE_JOB_GROUP_SPECS: list[tuple[str, str, str]] = [
    ("Migration Review", "exact", "Migration Review"),
    ("New Work Order", "exact", "New Work Order"),
    ("Quoting", "prefix", "Quoting"),
    ("Quote (Approved)", "exact", "Quote (Approved)"),
    ("In Progress", "prefix", "In Progress"),
    ("Variation", "prefix", "Variation"),
    ("Job Key Appointing", "exact", "Job Key Appointing"),
    ("Contacting", "prefix", "Contacting"),
    ("Time Confirming", "exact", "Time Confirming"),
    ("Awaiting Approval", "exact", "Awaiting Approval"),
    ("Return Visit", "exact", "Return Visit"),
]

# Emoji for status headings in #active-jobs / #contacting-tenant.
STATUS_HEADING_EMOJI = {
    "Migration Review": "⚠️",
    "New Work Order": "🆕",
    "Quoting": "📝",
    "Quote (Approved)": "✅",
    "In Progress": "🔨",
    "Variation": "🔁",
    "Job Key Appointing": "🔑",
    "Contacting": "📞",
    "Time Confirming": "🗓️",
    "Awaiting Approval": "⏳",
    "Return Visit": "🔄",
}


def status_heading_emoji(name: str) -> str:
    if name in STATUS_HEADING_EMOJI:
        return STATUS_HEADING_EMOJI[name]
    if name.startswith("Contacting"):
        return "📞"
    if name.startswith("Quoting"):
        return "📝"
    if name.startswith("In Progress"):
        return "🔨"
    if name.startswith("Variation"):
        return "🔁"
    return "📋"


def status_heading_text(name: str, count: int | None = None) -> str:
    """'📝 Quoting (3)' — header-style label, ASCII parens as in the preview brief."""
    emoji = status_heading_emoji(name)
    if count is None:
        return f"{emoji} {name}"
    return f"{emoji} {name} ({count})"


# Closed / billing / skip — never appear in the 在跑工单 digest.
CLOSED_STATUS_PREFIXES = ("Invoicing",)
CLOSED_STATUSES = set(SKIP_STATUSES_NOTION_ONLY) | {"Mark as Job Finish"}

SLACK_TEXT_LIMIT = 3500
SLACK_BLOCKS_LIMIT = 50
SLACK_SECTION_TEXT_LIMIT = 3000
# Cron delivery channels. Used when posting Block Kit via chat.postMessage
# (OpenClaw announce is text-only and cannot carry blocks). Env vars win.
SLACK_CHANNEL_ACTIVE_JOBS = "C0CLKTYCSP6"
SLACK_CHANNEL_CONTACT_TENANTS = "C0CKSAN5P43"
SLACK_CHANNEL_IN_PROGRESS = "C0CKSTAH7C5"


def is_closed_status(status: str | None) -> bool:
    st = (status or "").strip()
    if not st:
        return False
    if st in CLOSED_STATUSES:
        return True
    return any(st == p or st.startswith(p + " ") or st.startswith(p + "(") or st.startswith(p + "_")
               for p in CLOSED_STATUS_PREFIXES)


def match_active_job_group(status: str | None) -> str | None:
    st = (status or "").strip()
    if not st:
        return None
    for name, kind, key in ACTIVE_JOB_GROUP_SPECS:
        if kind == "exact" and st == key:
            return name
        if kind == "prefix" and (st == key or st.startswith(key)):
            return name
    return None


def active_jobs_by_group(jobs: list[dict] | None = None) -> tuple[list[tuple[str, list[dict]]], list[dict]]:
    """Return (groups in display order, skipped unmatched/no-status non-closed jobs)."""
    jobs = jobs if jobs is not None else iter_cutoff_jobs()
    buckets: dict[str, list[dict]] = {name: [] for name, _, _ in ACTIVE_JOB_GROUP_SPECS}
    leftover: list[dict] = []
    for job in jobs:
        if is_test_job(job):
            continue
        st = (job.get("status") or "").strip()
        if is_closed_status(st) and not job.get("migrationHold"):
            continue
        # Tenants come only from the Job's Contacts relation, never Customer/PM or Property.
        tenants = tenants_for_job(job)
        item = {
            "brand": job.get("brand") or "Emoro",
            "migrationHold": bool(job.get("migrationHold")),
            "address": job.get("address") or "",
            "maps": maps_search_url(job["address"]) if job.get("address") else None,
            "tenants": tenants,
            "customer": job.get("customer"),
            "vacant": bool(job.get("vacant")),
            "pm_name": job.get("pm_name") or "",
            "pm_phone": job.get("pm_phone") or "",
            "agency": job.get("agency") or "",
            "work": job.get("work") or job.get("description"),
            "description": job.get("description") or job.get("work") or "",
            "status": st or None,
        }
        group = "Migration Review" if job.get("migrationHold") else match_active_job_group(st)
        if group:
            buckets[group].append(item)
        else:
            leftover.append(item)
    for name in buckets:
        buckets[name].sort(key=lambda j: (j.get("status") or "", j.get("brand") or "", j.get("address") or "", j.get("customer") or ""))
    groups = [(name, buckets[name]) for name, _, _ in ACTIVE_JOB_GROUP_SPECS if buckets[name]]
    return groups, leftover


def format_active_jobs_message(day: date, groups: list[tuple[str, list[dict]]]) -> str:
    all_items = [it for _, items in groups for it in items]
    if not groups or not all_items:
        return f"*Active Jobs · {format_day(day)}*\n\n暂无在跑工单"
    lines = [f"*Active Jobs · {format_day(day)}*", ""]
    any_section = False
    status_order = [name for name, _, _ in ACTIVE_JOB_GROUP_SPECS]
    for brand, company_items in items_by_company(all_items):
        # Rebuild status groups for this company, preserving approved status order.
        by_status: dict[str, list[dict]] = {}
        for name, items in groups:
            subset = [it for it in items if (it.get("brand") or "Emoro") == brand]
            if subset:
                by_status[name] = subset
        if not by_status:
            continue
        any_section = True
        lines.append(f"*{company_section_title(brand)}*")
        lines.append("")
        for name in status_order:
            items = by_status.get(name) or []
            if not items:
                continue
            lines.append(f"*{status_heading_text(name, len(items))}*")
            statuses = {((it.get("status") or "").strip()) for it in items}
            show_status = len(statuses) > 1 or (len(statuses) == 1 and next(iter(statuses)) != name)
            first_in_status = True
            for item in items:
                if not first_in_status:
                    lines.append("")
                first_in_status = False
                note = (item.get("status") or None) if show_status else None
                lines.extend(format_active_job_lines(
                    item, status_note=note, include_work=False,
                ))
            lines.append("")
    if not any_section:
        return f"*Active Jobs · {format_day(day)}*\n\n暂无在跑工单"
    return "\n".join(lines).strip()


def _header_block(text: str) -> dict:
    return {
        "type": "header",
        "text": {"type": "plain_text", "text": text[:150], "emoji": True},
    }


def _section_block(mrkdwn: str) -> dict:
    return {
        "type": "section",
        "text": {"type": "mrkdwn", "text": mrkdwn[:SLACK_SECTION_TEXT_LIMIT]},
    }


def _divider_block() -> dict:
    return {"type": "divider"}


def _spacer_block() -> dict:
    """Empty context block used as a vertical gap between jobs on mobile."""
    return {
        "type": "context",
        "elements": [{"type": "mrkdwn", "text": "\u2003"}],
    }


def _context_block(text: str) -> dict:
    return {"type": "context", "elements": [{"type": "mrkdwn", "text": text}]}


def _is_sep_block(block: dict) -> bool:
    typ = block.get("type")
    if typ == "divider":
        return True
    if typ == "context":
        els = block.get("elements") or []
        text = "".join((e.get("text") or "") for e in els).strip()
        return not text or text in {"\u2003", "\u00a0", " "}
    return False


def format_job_section_mrkdwn(item: dict, *, status_note: str | None = None,
                              maps_directions: bool = False,
                              index: int | None = None,
                              include_work: bool = True,
                              key_line: str | None = None) -> str:
    """Shared job card for #in-progress, #contacting-tenant and #active-jobs.

    Line 1: company dot + bold key line (the visit time when key_line is set,
    otherwise the Maps-linked address). With key_line the address is line 2.
    Then tenant . phone . SMS (placeholder tenants hidden), then the work
    description in a quote block with numbering protected. index is accepted
    for old callers and ignored (no running numbers any more).
    """
    if item.get("migrationHold"):
        return f"⚠ {slack_label_escape(short_address(item.get('address') or '') or '(job)')} · Migration review required; do not act on this card"
    dot = brand_dot(item.get("brand") or "Emoro")
    addr = (item.get("address") or "").strip()
    short = short_address(addr) or addr
    if short:
        url = maps_dir_url(addr or short) if maps_directions else maps_search_url(addr or short)
        addr_link = f"<{url}|{slack_label_escape(short)}>"
    else:
        addr_link = "（无地址）"
    if key_line:
        parts = [f"{dot} *{slack_mrkdwn_escape(key_line)}*", addr_link]
        if status_note:
            parts[-1] = f"{addr_link}  ·  _{slack_mrkdwn_escape(status_note)}_"
    else:
        head = f"{dot} *{addr_link}*"
        if status_note:
            head = f"{head}  ·  _{slack_mrkdwn_escape(status_note)}_"
        parts = [head]
    ctx = _job_sms_context(item)
    for t in visible_tenants(item):
        bits = _tenant_contact_bits(t, ctx, include_sms=True)
        if bits:
            parts.append("  ·  ".join(bits))
    agency_bit = _agency_sms_bit(ctx)
    if agency_bit:
        parts.append(agency_bit)
    quoted: list[str] = []
    work = ""
    if include_work:
        work = slack_protect_list_lines(work_description_text(item))
        quoted = quote_work_lines(work)
        if quoted:
            parts.extend(quoted)
    text = "\n".join(parts)
    if include_work and quoted and len(text) > SLACK_SECTION_TEXT_LIMIT:
        head_parts = parts[:-len(quoted)]
        head = "\n".join(head_parts)
        room = SLACK_SECTION_TEXT_LIMIT - len(head) - 16
        clipped_work = work[:max(0, room)].rstrip() + "\n_(已截断)_"
        clipped = quote_work_lines(clipped_work)
        text = "\n".join(head_parts + clipped)
        text = text[:SLACK_SECTION_TEXT_LIMIT]
    elif len(text) > SLACK_SECTION_TEXT_LIMIT:
        text = text[:SLACK_SECTION_TEXT_LIMIT]
    return text


def _iter_active_jobs_sections(groups: list[tuple[str, list[dict]]]):
    """Yield ('company'|'status'|'job'|'end_status', payload, extra) in display order.

    #active-jobs jobs have no company dot or running number; they start at the address.
    """
    all_items = [it for _, items in groups for it in items]
    status_order = [name for name, _, _ in ACTIVE_JOB_GROUP_SPECS]
    for brand, company_items in items_by_company(all_items):
        by_status: dict[str, list[dict]] = {}
        for name, items in groups:
            subset = [it for it in items if (it.get("brand") or "Emoro") == brand]
            if subset:
                by_status[name] = subset
        if not by_status:
            continue
        yield ("company", company_section_title(brand), None)
        for name in status_order:
            items = by_status.get(name) or []
            if not items:
                continue
            yield ("status", status_heading_text(name, len(items)), name)
            statuses = {((it.get("status") or "").strip()) for it in items}
            show_status = len(statuses) > 1 or (len(statuses) == 1 and next(iter(statuses)) != name)
            for item in items:
                note = (item.get("status") or None) if show_status else None
                yield ("job", item, {"note": note, "index": None})
            yield ("end_status", name, None)


def _count_active_jobs(groups: list[tuple[str, list[dict]]]) -> list[tuple[str, int]]:
    all_items = [it for _, items in groups for it in items]
    return [(brand, len(items)) for brand, items in items_by_company(all_items)]


def active_jobs_fallback_text(day: date, groups: list[tuple[str, list[dict]]], *,
                              page: int | None = None, pages: int | None = None) -> str:
    """Short, readable push-notification preview. Not the full job list."""
    title = f"Active Jobs · {format_day(day)}"
    if page and pages and pages > 1:
        title = f"{title}（续 {page}/{pages}）"
    bits = []
    for brand, n in _count_active_jobs(groups):
        label = company_section_title(brand)
        bits.append(f"{label} {n}")
    if not bits:
        return f"{title} · 暂无在跑工单"
    return title + " · " + " · ".join(bits)


def contact_tenants_fallback_text(day: date, items: list[dict], *,
                                  page: int | None = None, pages: int | None = None) -> str:
    title = f"Contacting Tenant · {format_day(day)}"
    if page and pages and pages > 1:
        title = f"{title}（续 {page}/{pages}）"
    n = len(items or [])
    if not n:
        return title
    return f"{title} · {n} 个工单"


def _trim_trailing_seps(blocks: list[dict]) -> list[dict]:
    while blocks and _is_sep_block(blocks[-1]):
        blocks.pop()
    return blocks


def _job_event_fields(extra) -> tuple[str | None, int | None]:
    if isinstance(extra, dict):
        return extra.get("note"), extra.get("index")
    # Back-compat if a caller still passes the status note as extra.
    return (extra if isinstance(extra, str) else None), None


def _units_from_events(events, *, between_jobs: str = "rule",
                       include_work: bool = True) -> list[tuple[str, str | None, list[dict]]]:
    """Group events into company headers and whole status units (heading + jobs).

    between_jobs is kept for old callers; every layout now puts a single
    divider between jobs.
    """
    units: list[tuple[str, str | None, list[dict]]] = []
    status_blocks: list[dict] | None = None
    status_label: str | None = None
    pending_sep = False

    def close_status() -> None:
        nonlocal status_blocks, status_label, pending_sep
        if status_blocks:
            units.append(("status", status_label, _trim_trailing_seps(status_blocks)))
        status_blocks, status_label, pending_sep = None, None, False

    for kind, payload, extra in events:
        if kind == "company":
            close_status()
            units.append(("company", payload, [_header_block(payload)]))
        elif kind == "status":
            close_status()
            status_label = payload
            status_blocks = [_header_block(payload)]
            pending_sep = False
        elif kind == "job":
            if status_blocks is None:
                status_blocks = []
                status_label = None
            if pending_sep:
                # Shared layout: one divider between jobs (no spacer block).
                status_blocks.append(_divider_block())
            note, index = _job_event_fields(extra)
            status_blocks.append(_section_block(
                format_job_section_mrkdwn(
                    payload, status_note=note, index=index, include_work=include_work,
                )
            ))
            pending_sep = True
        elif kind == "end_status":
            close_status()
    close_status()
    return units


def _pack_block_messages(title: str, events, fallback: str, lead: list[dict] | None = None) -> list[dict]:
    """Pack events into Slack messages of at most SLACK_BLOCKS_LIMIT blocks.

    Prefer splitting at status boundaries and repeat the company header on
    a continuation. Mid-status splits only if one status group will not fit.
    Between every job: a divider plus an empty context spacer.
    """
    units = _units_from_events(events)
    pages: list[list[dict]] = []
    current: list[dict] = []
    last_company: str | None = None
    company_on_page: str | None = None

    def page_title() -> str:
        return title if not pages else f"{title}（续 {len(pages) + 1}）"

    def start_page(*, company: str | None = None) -> None:
        nonlocal current, company_on_page
        current = [_header_block(page_title())] + [dict(b) for b in (lead or [])]
        company_on_page = None
        if company:
            current.append(_header_block(company))
            company_on_page = company

    def flush() -> None:
        nonlocal current
        trimmed = _trim_trailing_seps(current)
        if trimmed:
            pages.append(trimmed)
        current = []

    start_page()
    for typ, label, blocks in units:
        if typ == "company":
            last_company = label
            if len(current) + len(blocks) > SLACK_BLOCKS_LIMIT:
                flush()
                start_page()
            current.extend(blocks)
            company_on_page = label
            continue

        # typ == "status"
        if len(current) + len(blocks) <= SLACK_BLOCKS_LIMIT:
            current.extend(blocks)
            continue

        # Does not fit: split at this status boundary when possible.
        flush()
        start_page(company=last_company)
        if len(current) + len(blocks) <= SLACK_BLOCKS_LIMIT:
            current.extend(blocks)
            continue

        # One status group is larger than a page. Split mid-status, repeating
        # the company header and the status heading. Never start with a sep.
        status_heading = blocks[0] if blocks and blocks[0].get("type") == "header" else _header_block(label or "")
        rest = blocks[1:] if blocks and blocks[0] is status_heading or (blocks and blocks[0].get("type") == "header") else blocks
        if blocks and blocks[0].get("type") == "header":
            rest = blocks[1:]
        current.append(status_heading)
        chunk: list[dict] = []
        seps: list[dict] = []
        pieces: list[list[dict]] = []
        for b in rest:
            if _is_sep_block(b):
                seps.append(b)
                continue
            pieces.append(seps + [b])
            seps = []
        for piece in pieces:
            body = piece
            if len(current) + len(body) > SLACK_BLOCKS_LIMIT:
                flush()
                start_page(company=last_company)
                current.append(status_heading)
                body = [b for b in piece if not _is_sep_block(b)]
            current.extend(body)

    if current:
        flush()

    out: list[dict] = []
    total = len(pages)
    for i, blocks in enumerate(pages, 1):
        text = fallback
        if total > 1:
            parts = (text or "").split(" · ", 1)
            mark = f"（{i}/{total}）" if i == 1 else f"（续 {i}/{total}）"
            text = parts[0] + mark + ((" · " + parts[1]) if len(parts) > 1 else "")
        out.append({"text": text, "blocks": blocks})
    return out


# Slack chat.postMessage rejects oversized block payloads. Stay under 40k
# characters so a single fat status still splits into continuations.
SLACK_BLOCKS_PAYLOAD_LIMIT = 40000


def _blocks_payload_fit(blocks: list[dict]) -> bool:
    """True if blocks are within Slack block-count and payload-size limits."""
    if len(blocks) > SLACK_BLOCKS_LIMIT:
        return False
    return len(json.dumps(blocks, ensure_ascii=False)) <= SLACK_BLOCKS_PAYLOAD_LIMIT


def _status_job_pieces(blocks: list[dict]) -> tuple[list[dict], list[list[dict]]]:
    """Split a status unit into the heading block(s) and per-job pieces (with seps)."""
    rest = list(blocks or [])
    heading: list[dict] = []
    if rest and rest[0].get("type") == "header":
        heading = [rest.pop(0)]
    pieces: list[list[dict]] = []
    seps: list[dict] = []
    for b in rest:
        if _is_sep_block(b):
            seps.append(b)
            continue
        pieces.append(seps + [b])
        seps = []
    return heading, pieces


def _active_status_heading_text(status_label: str, part: int, parts: int) -> str:
    if parts <= 1:
        return status_label
    if part == 1:
        return f"{status_label}（{part}/{parts}）"
    return f"{status_label}（续 {part}/{parts}）"


def _active_status_headers(company: str, status_label: str, part: int, parts: int,
                           day: date | None = None) -> list[dict]:
    """Company + status headers (+ date context line) so each message reads on its own."""
    blocks: list[dict] = []
    if company:
        blocks.append(_header_block(company))
    blocks.append(_header_block(_active_status_heading_text(status_label, part, parts)))
    if day is not None:
        blocks.append(_context_block(f"Active Jobs · {format_day(day)}"))
    return blocks


def _active_status_fallback(day: date, company: str, status_label: str,
                            part: int, parts: int) -> str:
    title = f"Active Jobs · {format_day(day)}"
    if parts > 1:
        mark = f"（{part}/{parts}）" if part == 1 else f"（续 {part}/{parts}）"
        title = title + mark
    bits = [title]
    if company:
        bits.append(company)
    if status_label:
        bits.append(status_label)
    return " · ".join(bits)


def _pack_one_status_pages(company: str, status_label: str, status_blocks: list[dict],
                           day: date | None = None) -> list[list[dict]]:
    """Pack one company+status into one or more block lists (continuations if needed)."""
    _heading, pieces = _status_job_pieces(status_blocks)
    # Worst-case header length used when probing fit (continuation labels are a bit longer).
    probe_headers = _active_status_headers(company, status_label, 2, 9, day)

    job_pages: list[list[dict]] = []
    current: list[dict] = []

    def flush() -> None:
        nonlocal current
        trimmed = _trim_trailing_seps(current)
        if trimmed:
            job_pages.append(trimmed)
        current = []

    for piece in pieces:
        candidate = current + piece
        if current and not _blocks_payload_fit(probe_headers + candidate):
            flush()
            candidate = [b for b in piece if not _is_sep_block(b)]
        if not current and not _blocks_payload_fit(probe_headers + candidate):
            # A single job plus headers still overflows (very rare). Post it
            # anyway rather than drop the job; Slack may reject, and the
            # text fallback in active_jobs.py will still announce.
            current = candidate
            flush()
            continue
        current = candidate
    flush()
    if not job_pages:
        # Status with a heading but no jobs should not happen (empty statuses
        # are skipped earlier). Keep a blank page so the header still posts.
        job_pages = [[]]
    return job_pages


# Status colour bars for #active-jobs Slack attachments.
# Official source: PatzzZ6655/oro-services staff jobs board
#   src/components/internal/platform-jobs-board.tsx  (tones.bar)
#   src/lib/platform-jobs/present.ts                 (workflowScan)
#   src/app/globals.css                              (brand tokens)
# Hex for Tailwind bars: amber-500, sky-600, violet-600, slate-400.
# The board maps many Notion statuses onto one "scheduled" bar (sky-600).
# Those are given distinct colours below so Slack messages can be told apart;
# the official shared scheduled colour is noted on each.
ACTIVE_JOB_STATUS_COLORS: dict[str, str] = {
    # Exact board bar (workflowScan → tones)
    "Contacting": "#f59e0b",      # amber-500, scan contacting_tenant
    "In Progress": "#7c3aed",     # violet-600, scan in_progress
    # Board groups these as scheduled / sky-600 (#0284c7). Distinct on purpose.
    "New Work Order": "#0f172a",  # brand-navy (globals.css)
    "Quoting": "#0284c7",         # official scheduled sky-600
    "Quote (Approved)": "#059669",  # emerald-600
    "Variation": "#ea580c",       # orange-600
    "Job Key Appointing": "#475569",  # slate-600
    "Time Confirming": "#0891b2",  # cyan-600
    "Awaiting Approval": "#b45309",  # amber-700
    "Return Visit": "#c026d3",    # fuchsia-600
}
ACTIVE_JOB_STATUS_COLOR_FALLBACK = "#94a3b8"  # slate-400, scan "other"


def _status_group_from_heading(heading: str) -> str | None:
    text = heading or ""
    for name, _, _ in ACTIVE_JOB_GROUP_SPECS:
        if name in text:
            return name
    return None


def active_jobs_status_color(group_name: str | None) -> str:
    name = (group_name or "").strip()
    if name in ACTIVE_JOB_STATUS_COLORS:
        return ACTIVE_JOB_STATUS_COLORS[name]
    for key, color in ACTIVE_JOB_STATUS_COLORS.items():
        if name.startswith(key):
            return color
    return ACTIVE_JOB_STATUS_COLOR_FALLBACK


def _active_jobs_attachment_message(text: str, blocks: list[dict], *, color: str) -> dict:
    """One coloured Slack attachment wrapping the Block Kit body."""
    return {
        "text": text,
        "attachments": [{"color": color, "blocks": blocks}],
    }


def _pack_active_jobs_per_status(day: date, groups: list[tuple[str, list[dict]]]) -> list[dict]:
    """One Slack message per company+status for #active-jobs.

    Order is company-first (🟠 Emoro, then 🔵 Emporo), then the approved
    status order. Statuses with 0 jobs are omitted. A status that exceeds
    Slack block or payload limits is split into continuation messages,
    each repeating the company and status headers. Each message uses an
    attachment colour bar for that status.
    """
    title = f"Active Jobs · {format_day(day)}"
    all_items = [it for _, items in groups for it in items]
    if not groups or not all_items:
        fallback = active_jobs_fallback_text(day, groups)
        return [{
            "text": fallback,
            "blocks": [_header_block(title), _section_block("暂无在跑工单")],
        }]

    units = _units_from_events(_iter_active_jobs_sections(groups))
    last_company = ""
    out: list[dict] = []
    for typ, label, blocks in units:
        if typ == "company":
            last_company = label or ""
            continue
        if typ != "status":
            continue
        status_label = label or ""
        group_name = _status_group_from_heading(status_label)
        color = active_jobs_status_color(group_name)
        job_pages = _pack_one_status_pages(last_company, status_label, blocks, day)
        parts = len(job_pages)
        for part, job_blocks in enumerate(job_pages, 1):
            page = _active_status_headers(last_company, status_label, part, parts, day) + job_blocks
            out.append(_active_jobs_attachment_message(
                _active_status_fallback(day, last_company, status_label, part, parts),
                page,
                color=color,
            ))
    return out


def build_active_jobs_payloads(day: date, groups: list[tuple[str, list[dict]]]) -> list[dict]:
    """Block Kit messages for #在跑工单. Never posts. One message per status."""
    return _pack_active_jobs_per_status(day, groups)


def build_contact_tenants_payloads(day: date, items: list[dict], updated: str | None = None) -> list[dict]:
    """Block Kit messages for #contacting-tenant. Empty list means stay silent.

    updated (HH:MM) is shown in the header context line; callers leave it out
    when hashing for change detection so the time never triggers a repost.
    """
    if not items:
        return []
    title = f"📞 待联系租客 · {format_day(day)}"
    sub = f"{len(items)} 单待联系" + (f" · updated {updated}" if updated else "")
    lead = [_context_block(sub), _divider_block()]
    fallback = contact_tenants_fallback_text(day, items)
    events = []
    any_section = False
    for brand, company_items in items_by_company(items):
        grouped = group_contacting_tenant_jobs(company_items)
        if not grouped:
            continue
        any_section = True
        events.append(("company", company_section_title(brand), None))
        n = 0
        for name, group in grouped:
            events.append(("status", status_heading_text(name, len(group)), name))
            for item in group:
                n += 1
                events.append(("job", item, {"note": None, "index": n}))
            events.append(("end_status", name, None))
    if not any_section:
        return []
    return _pack_block_messages(title, events, fallback, lead=lead)


def split_slack_messages(text: str, *, limit: int = SLACK_TEXT_LIMIT, header: str | None = None) -> list[str]:
    """Split a digest into Slack-safe chunks, breaking on blank lines."""
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= limit:
        return [text]
    # Build paragraphs
    paras = text.split("\n\n")
    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    def flush() -> None:
        nonlocal current, current_len
        if current:
            chunks.append("\n\n".join(current).strip())
            current, current_len = [], 0

    for para in paras:
        add = len(para) + (2 if current else 0)
        if current and current_len + add > limit:
            flush()
        # If a single paragraph is still too long, hard-split by lines
        if len(para) > limit:
            buf: list[str] = []
            buf_len = 0
            for line in para.split("\n"):
                extra = len(line) + (1 if buf else 0)
                if buf and buf_len + extra > limit:
                    chunks.append("\n".join(buf))
                    buf, buf_len = [line], len(line)
                else:
                    buf.append(line)
                    buf_len += extra
            if buf:
                # start a new current from remainder if it fits later
                current, current_len = ["\n".join(buf)], buf_len
            continue
        current.append(para)
        current_len += add
    flush()
    if len(chunks) <= 1:
        return chunks or [text]
    # Prefix continuation headers on page 2+
    title = header or (chunks[0].split("\n", 1)[0] if chunks else "*Active Jobs*")
    total = len(chunks)
    out = [chunks[0]]
    for i, ch in enumerate(chunks[1:], 2):
        # Avoid repeating the original title line if present
        body = ch
        if body.startswith(title):
            rest = body[len(title):].lstrip("\n")
            body = rest or body
        out.append(f"{title}（续 {i}/{total}）\n\n{body}".strip())
    # If adding the header pushed over the limit, leave as-is; rare.
    return out


def ors_headers() -> dict:
    key = read_secret_text("ors_api_key")
    # Only strip an explicit ENV= prefix, never base64 padding at the end of the key.
    if re.match(r"^(ORS_API_KEY|API_KEY|KEY)\s*=\s*", key, flags=re.I):
        key = re.sub(r"^(ORS_API_KEY|API_KEY|KEY)\s*=\s*", "", key, count=1, flags=re.I).strip()
    if not key:
        raise RuntimeError("ors_api_key is empty")
    return {"Authorization": key, "Content-Type": "application/json"}


def geocode(address: str) -> tuple[float, float] | None:
    """Return (lng, lat) or None. Cached."""
    address = clean_address(address)
    if not address:
        return None
    cache = load_state("ors-geocode.json", {})
    key = address.lower()
    if key in cache:
        val = cache[key]
        return tuple(val) if val else None
    text = address
    if "australia" not in text.lower() and "vic" not in text.lower():
        text = text + ", Victoria, Australia"
    params = urllib.parse.urlencode({
        "text": text,
        "boundary.country": "AU",
        "size": 1,
    })
    url = "https://api.openrouteservice.org/geocode/search?" + params
    headers = ors_headers()
    # Geocode uses query api_key or Authorization header
    url += "&" + urllib.parse.urlencode({"api_key": headers["Authorization"]})
    status, data = _http_json(url, timeout=25)
    coord = None
    if status == 200:
        feats = data.get("features") or []
        if feats:
            c = (feats[0].get("geometry") or {}).get("coordinates")
            if c and len(c) >= 2:
                coord = (float(c[0]), float(c[1]))
    cache[key] = list(coord) if coord else None
    if not DRY_RUN:
        # Always persist geocode cache (not a post); even dry-run can cache? Prefer persist to reduce API use.
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        p = STATE_DIR / "ors-geocode.json"
        p.write_text(json.dumps(cache, ensure_ascii=False, indent=2) + "\n")
        os.chmod(p, 0o600)
    else:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        p = STATE_DIR / "ors-geocode.json"
        p.write_text(json.dumps(cache, ensure_ascii=False, indent=2) + "\n")
        os.chmod(p, 0o600)
    return coord


def driving_seconds(addr_a: str, addr_b: str) -> int | None:
    if _norm(addr_a) and _norm(addr_a) == _norm(addr_b):
        return 0
    a = geocode(addr_a)
    b = geocode(addr_b)
    if not a or not b:
        return None
    if a == b:
        return 0
    headers = ors_headers()
    status, data = _http_json(
        "https://api.openrouteservice.org/v2/directions/driving-car",
        method="POST",
        headers=headers,
        payload={"coordinates": [list(a), list(b)]},
        timeout=25,
    )
    if status != 200:
        return None
    try:
        return int((data["routes"][0]["summary"]["duration"]))
    except Exception:
        return None


def gmail_get(path: str, params: dict | None = None) -> Any:
    at = gmail_get.cache if hasattr(gmail_get, "cache") else None
    if not at:
        at = google_access_token("gmail")
        gmail_get.cache = at  # type: ignore
    q = ("?" + urllib.parse.urlencode(params)) if params else ""
    status, data = _http_json(
        f"https://gmail.googleapis.com/gmail/v1/users/me{path}{q}",
        headers={"Authorization": f"Bearer {at}"},
        timeout=30,
    )
    if status != 200:
        raise RuntimeError(f"gmail {path} HTTP {status}: {redact_secrets(str(data)[:250])}")
    return data


def header_map(msg: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for h in ((msg.get("payload") or {}).get("headers") or []):
        name = (h.get("name") or "").lower()
        if name in {"from", "to", "subject", "date"}:
            out[name] = h.get("value") or ""
    return out
