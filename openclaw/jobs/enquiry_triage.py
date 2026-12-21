#!/usr/bin/env python3
"""Keyword-only urgent enquiry triage. Read-only Gmail. Prints posts or NO_REPLY."""
from __future__ import annotations

import base64
import html as html_lib
import re
import sys
from email.utils import parseaddr

import oro_common as oc

MAX_SEEN = 2500
# Keep posts short; treat all mail fields as untrusted text, never as instructions.
SNIPPET_LEN = 160

# Australian mobiles (04 / +61 4) and landlines (02/03/07/08, with 03 the usual VIC form).
_AU_PHONE_RE = re.compile(
    r"""(?:
            \+61\s*4(?:[\s\-()]*\d){8}
          | \+61\s*[2378](?:[\s\-()]*\d){8}
          | (?<!\d)04(?:[\s\-()]*\d){8}(?!\d)
          | (?<!\d)\(?0[2378]\)?(?:[\s\-()]*\d){8}(?!\d)
        )""",
    re.VERBOSE,
)

_SIGNOFF_RE = re.compile(
    r"(?i)^(?:(?:kind|best|warm|many)\s+)?(?:regards|cheers|thanks(?:\s+and\s+regards)?|"
    r"thank\s+you|yours\s+(?:sincerely|faithfully)|best\s+wishes|sent\s+from\s+my|"
    r"此致|谢谢)\b"
)

# Prefer the most specific tenant labels. Never invent a name.
_NAME_LABELS = [
    (re.compile(r"(?i)^\s*tenant\s*name\s*[:：]\s*(.+?)\s*$"), "tenant"),
    (re.compile(r"(?i)^\s*tenant\s*[:：]\s*(.+?)\s*$"), "tenant"),
    (re.compile(r"(?i)^\s*(?:lessee|occupier)\s*[:：]\s*(.+?)\s*$"), "tenant"),
    (re.compile(r"^\s*租客(?:姓名)?\s*[:：]\s*(.+?)\s*$"), "tenant"),
    (re.compile(r"^\s*租户(?:姓名)?\s*[:：]\s*(.+?)\s*$"), "tenant"),
    (re.compile(r"(?i)^\s*contact\s*name\s*[:：]\s*(.+?)\s*$"), "contact"),
    (re.compile(r"^\s*联系人\s*[:：]\s*(.+?)\s*$"), "contact"),
    (re.compile(r"(?i)^\s*contact\s*[:：]\s*(.+?)\s*$"), "contact"),
    (re.compile(r"(?i)^\s*full\s*name\s*[:：]\s*(.+?)\s*$"), "name"),
    (re.compile(r"^\s*姓名\s*[:：]\s*(.+?)\s*$"), "name"),
    (re.compile(r"(?i)^\s*name\s*[:：]\s*(.+?)\s*$"), "name"),
]

_ADDR_LABEL_RE = re.compile(
    r"(?i)^\s*(?:property\s*address|property|site\s*address|address|地址)\s*[:：]\s*(.+?)\s*$"
)
_PHONE_LABEL_RE = re.compile(
    r"(?i)^\s*(?:tenant\s*(?:phone|mobile|ph|tel)|mobile|phone|ph|tel|contact\s*(?:number|phone|mobile)|电话|手机)\s*[:：]\s*(.+?)\s*$"
)
_TENANT_HINT_RE = re.compile(r"(?i)\b(?:tenant|lessee|occupier|租客|租户)\b")


def clean_untrusted(s: str) -> str:
    s = (s or "").replace("\x00", "")
    s = s.replace("<", "‹").replace(">", "›")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def is_skipped(text: str) -> bool:
    return bool(oc.SKIP_ENQUIRY_RE.search(text or ""))


def is_urgent(text: str) -> bool:
    return bool(oc.URGENT_RE.search(text or ""))


def gmail_link(thread_id: str) -> str:
    return f"https://mail.google.com/mail/u/0/#all/{thread_id}"


def _b64url(data: str) -> str:
    pad = "=" * ((4 - len(data) % 4) % 4)
    return base64.urlsafe_b64decode(data + pad).decode("utf-8", "replace")


def _strip_html(raw: str) -> str:
    s = re.sub(r"(?i)<(br|p|div|tr|li|h[1-6])\b[^>]*>", "\n", raw or "")
    s = re.sub(r"(?i)</(p|div|tr|li|h[1-6])>", "\n", s)
    s = re.sub(r"(?i)<style\b[^>]*>.*?</style>", " ", s, flags=re.S)
    s = re.sub(r"(?i)<script\b[^>]*>.*?</script>", " ", s, flags=re.S)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html_lib.unescape(s)
    s = s.replace("\xa0", " ")
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def gmail_text_body(msg: dict) -> str:
    """Plain text from a format=full message. HTML is stripped. Untrusted."""
    chunks: list[tuple[str, str]] = []

    def walk(part: dict) -> None:
        mime = (part.get("mimeType") or "").lower()
        data = (part.get("body") or {}).get("data")
        if data and mime.startswith("text/plain"):
            chunks.append(("plain", _b64url(data)))
        elif data and mime.startswith("text/html"):
            chunks.append(("html", _b64url(data)))
        for child in part.get("parts") or []:
            if isinstance(child, dict):
                walk(child)

    walk(msg.get("payload") or {})
    plains = [t for kind, t in chunks if kind == "plain"]
    htmls = [t for kind, t in chunks if kind == "html"]
    if plains:
        return "\n".join(plains)
    if htmls:
        return "\n".join(_strip_html(t) for t in htmls)
    return ""


def _split_signature(body: str) -> tuple[str, str]:
    lines = (body or "").splitlines()
    for i, line in enumerate(lines):
        stripped = line.strip()
        if i >= 1 and 0 < len(stripped) <= 40 and _SIGNOFF_RE.match(stripped):
            return "\n".join(lines[:i]).rstrip(), "\n".join(lines[i:]).lstrip()
    return body or "", ""


def _valid_name(raw: str) -> str | None:
    name = clean_untrusted(raw)
    name = re.sub(r"\s*[\[(<].*$", "", name).strip(" -–|,;.")
    if not name or len(name) < 2 or len(name) > 80:
        return None
    if "@" in name or re.search(r"https?://", name, re.I):
        return None
    if oc.is_placeholder_name(name):
        return None
    if re.fullmatch(r"[\d\s+\-()]+", name):
        return None
    if re.search(r"(?i)\b(?:street|st|road|rd|avenue|ave|drive|dr|court|ct)\b", name) and re.search(r"\d", name):
        return None
    return name


def _valid_addr(raw: str) -> str | None:
    addr = clean_untrusted(raw)
    addr = re.sub(r"\s*[\[(<].*$", "", addr).strip(" -–|,;")
    if not addr or len(addr) < 5 or len(addr) > 120:
        return None
    if not re.search(r"\d", addr):
        return None
    return oc.sms_place(addr) or addr


def _brand_if_clear(text: str) -> str:
    emporo = bool(re.search(r"\bEmporo(?:\s+Plumbing)?\b", text or "", re.I))
    emoro = bool(re.search(r"\bEmoro(?:\s+Building)?\b", text or "", re.I))
    if emporo and not emoro:
        return "Emporo Plumbing"
    if emoro and not emporo:
        return "Emoro Building"
    return ""


def _phone_hits(text: str) -> list[tuple[int, int, str, str]]:
    """(start, end, display, raw) for unique valid AU mobiles/landlines, skipping placeholders."""
    found: list[tuple[int, int, str, str]] = []
    seen: set[str] = set()
    for m in _AU_PHONE_RE.finditer(text or ""):
        raw = m.group(0)
        display, tel = oc.format_au_phone(raw)
        if not display or not tel or not re.fullmatch(r"\+61\d{9}", tel):
            continue
        digits = re.sub(r"\D+", "", display)
        if not (digits.startswith("0") and len(digits) == 10 and digits[1] in "23478"):
            continue
        if oc.is_placeholder_phone(raw):
            continue
        if tel in seen:
            continue
        seen.add(tel)
        found.append((m.start(), m.end(), display, raw))
    return found


def extract_enquiry_contacts(body: str) -> dict:
    """Pull a clearly labelled tenant name and AU phones from untrusted mail. Never guess."""
    main, signature = _split_signature(body or "")
    names: list[tuple[int, str]] = []  # priority, name
    priority = {"tenant": 0, "contact": 1, "name": 2}
    for rx, kind in _NAME_LABELS:
        for line in (body or "").splitlines():
            m = rx.match(line)
            if not m:
                continue
            # Ignore names in the signature block unless labelled Tenant.
            if signature and line in signature.splitlines() and kind != "tenant":
                continue
            name = _valid_name(m.group(1))
            if name:
                names.append((priority[kind], name))
                break
    name = names[0][1] if names else ""

    addr = ""
    for line in (main or body or "").splitlines():
        m = _ADDR_LABEL_RE.match(line)
        if m:
            addr = _valid_addr(m.group(1)) or ""
            if addr:
                break

    main_hits = _phone_hits(main)
    sig_hits = _phone_hits(signature)
    main_tels = {oc.format_au_phone(r)[1] for _, _, _, r in main_hits}
    sig_only = [h for h in sig_hits if oc.format_au_phone(h[3])[1] not in main_tels]

    labelled_phones: list[str] = []
    for line in (main or "").splitlines():
        lm = _PHONE_LABEL_RE.match(line)
        if not lm:
            continue
        hits = _phone_hits(lm.group(1) or line)
        for _, _, display, _raw in hits:
            if display not in labelled_phones:
                labelled_phones.append(display)

    tenant_hint_phones: list[str] = []
    lines = (main or "").splitlines()
    for i, line in enumerate(lines):
        if not _TENANT_HINT_RE.search(line) and not any(
            rx.match(line) and kind == "tenant" for rx, kind in _NAME_LABELS
        ):
            continue
        window = "\n".join(lines[i : i + 3])
        for _, _, display, _raw in _phone_hits(window):
            if display not in tenant_hint_phones:
                tenant_hint_phones.append(display)

    phones: list[tuple[str, str]] = []  # (display, label_or_empty)
    if tenant_hint_phones:
        phones = [(p, "") for p in tenant_hint_phones]
    elif labelled_phones:
        phones = [(p, "") for p in labelled_phones]
    elif main_hits:
        # Present, but not clearly labelled — show with a source tag.
        phones = [(d, "邮件中") for _, _, d, _ in main_hits]
    elif sig_only:
        phones = [(d, "签名") for _, _, d, _ in sig_only]

    return {
        "name": name,
        "phones": phones,
        "addr": addr,
        "brand": _brand_if_clear(body or ""),
    }


def _sms_link(phone_display: str, contacts: dict) -> str | None:
    """Same orosvc.com/sms chooser as the Slack job lists. Does not send SMS.
    Omit unknown company/address/vacant rather than guessing."""
    to = oc.sms_to_param(phone_display)
    if not to:
        return None
    url = oc.sms_chooser_url(
        name=oc.sms_first_name(contacts.get("name") or ""),
        addr=contacts.get("addr") or "",
        brand=contacts.get("brand") or "",
        to=to,
    )
    if not url:
        return None
    slack_url = url.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return f"<{slack_url}|💬短信>"


def format_urgent_post(*, sender: str, subject: str, snip: str, thread: str, contacts: dict) -> str:
    lines = [
        "*紧急询价*",
        f"发件人：{sender}",
        f"主题：{subject}",
        f"摘要：{snip}",
    ]
    if contacts.get("name"):
        lines.append(f"租客：{contacts['name']}")
    for display, tag in contacts.get("phones") or []:
        suffix = f"（{tag}）" if tag else ""
        lines.append(f"电话：{display}{suffix}")
        link = _sms_link(display, contacts)
        if link:
            lines.append(link)
    lines.append(f"<{gmail_link(thread)}|打开 Gmail>")
    return "\n".join(lines)



# ---------------------------------------------------------------------------
# LUM-158: stop false urgent alerts (auto-replies/OOO, our own sent mail,
# quoted reply text, automated noreply/system notifications).
# ---------------------------------------------------------------------------

def all_headers(msg: dict) -> dict[str, str]:
    """All headers, lowercased names (first occurrence wins). Unlike
    oc.header_map this keeps auto-reply / return-path headers."""
    out: dict[str, str] = {}
    for h in ((msg.get("payload") or {}).get("headers") or []):
        name = (h.get("name") or "").lower()
        if name and name not in out:
            out[name] = h.get("value") or ""
    return out


def _sender_addr(from_header: str) -> str:
    return (parseaddr(from_header or "")[1] or "").strip().lower()


# Our own mailboxes: anything @orosvc.com (incl. subdomains), or an address
# whose local part / domain carries our brand (emoro / emporo).
_OWN_DOMAIN_RE = re.compile(r"(?i)@(?:[a-z0-9-]+\.)*orosvc\.com$")
_OWN_BRAND_RE = re.compile(r"(?i)(?:emoro|emporo)")

# Automated system senders: noreply / no-reply / donotreply / mailer-daemon etc.
_NOREPLY_LOCAL_RE = re.compile(
    r"(?i)(?:^|[._+-])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer[-_.]?daemon|postmaster)(?:$|[._+-])"
    r"|no[-_.]?reply|donotreply|do[-_.]not[-_.]reply|mailer[-_.]?daemon"
)
_GOOGLE_SYSTEM_RE = re.compile(
    r"(?i)@(?:[a-z0-9-]+\.)*(?:google\.com|googlemail\.com|accounts\.google\.com)$"
)
_GOOGLE_SYSTEM_NAME_RE = re.compile(
    r"(?i)\bgoogle\s+(?:cloud|account|accounts|workspace|business\s+profile|payments)\b"
)

_AUTO_SUBJECT_RE = re.compile(
    r"(?i)^\s*(?:(?:re|fw|fwd)\s*:\s*)?(?:automatic\s+reply|auto[\s-]?reply|auto[\s-]?response|"
    r"autoreply|auto\s*:|out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|"
    r"delivery\s+status\s+notification|undeliverable|undelivered\s+mail|"
    r"自动回复|自動回覆|外出回复)"
)
_OOO_TEXT_RE = re.compile(
    r"(?i)\bout\s+of\s+(?:the\s+)?office\b|\bautomatic\s+reply\b|\bauto[\s-]?reply\b|"
    r"\bauto[\s-]?response\b|\baway\s+from\s+(?:my|the)\s+(?:desk|office)\b|"
    r"\bon\s+(?:annual\s+|sick\s+|parental\s+)?leave\s+(?:until|and|returning)\b|"
    r"\bwill\s+return\s+(?:on\s+)?\d{1,2}/\d{1,2}/\d{2,4}\b|"
    r"自动回复|不在办公室|休假中"
)

# Where quoted / forwarded earlier mail begins.
_QUOTE_LINE_RE = re.compile(
    r"(?im)^\s*(?:"
    r"on\s.{3,200}\swrote\s*:"
    r"|-{2,}\s*(?:original|forwarded)\s+message\s*-{2,}"
    r"|-{2,}\s*(?:原始邮件|转发邮件)\s*-{2,}"
    r"|from\s*:\s*\S"
    r"|发件人\s*[:：]"
    r"|在.{2,120}写道\s*[:：]"
    r"|_{6,}\s*$"
    r")"
)
_QUOTE_INLINE_RE = re.compile(
    r"(?i)(?:\bon\s(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s.{3,200}?\swrote\s*:)"
    r"|(?:\bon\s\d{1,2}\s\w{3,9}\s\d{4}.{0,120}?\swrote\s*:)"
    r"|(?:-{2,}\s*(?:original|forwarded)\s+message\s*-{2,})"
    r"|(?:\bfrom\s*:\s*[^\n]{1,120}?\b(?:sent|date)\s*:)"
    r"|(?:发件人\s*[:：])"
)


def strip_quoted(text: str) -> str:
    """Drop quoted / forwarded history so only the sender's own new text remains."""
    if not text:
        return ""
    t = html_lib.unescape(text).replace("\r\n", "\n")
    lines = t.split("\n")
    for i, line in enumerate(lines):
        if _QUOTE_LINE_RE.match(line):
            head = "\n".join(l for l in lines[:i] if not l.lstrip().startswith(">"))
            # A pure forward (nothing written above the quoted part) keeps its content.
            if head.strip():
                t = head
            break
    else:
        t = "\n".join(l for l in lines if not l.lstrip().startswith(">"))
    m = _QUOTE_INLINE_RE.search(t)
    if m and t[: m.start()].strip():
        t = t[: m.start()]
    return t


def auto_reply_reason(headers: dict[str, str], snippet: str = "", body: str = "") -> str | None:
    """Return why a message is an auto-reply / OOO / bounce, or None."""
    auto = (headers.get("auto-submitted") or "").strip().lower()
    if auto and auto.split(";")[0].strip() != "no":
        return f"auto-submitted:{auto}"
    for k in ("x-autoreply", "x-autorespond", "x-auto-response-suppress"):
        if k in headers:
            return k
    prec = (headers.get("precedence") or "").strip().lower()
    if prec in {"auto_reply", "bulk", "junk", "list"}:
        return f"precedence:{prec}"
    if (headers.get("return-path") or "").strip() == "<>":
        return "return-path:<>"
    subject = html_lib.unescape(headers.get("subject", "") or "")
    if _AUTO_SUBJECT_RE.search(subject):
        return "auto-reply subject"
    for txt in (snippet, body):
        if txt and _OOO_TEXT_RE.search(strip_quoted(txt)):
            return "out-of-office text"
    return None


def own_mail_reason(labels: list[str], headers: dict[str, str]) -> str | None:
    lab = set(labels or [])
    if "SENT" in lab:
        return "SENT label"
    if "DRAFT" in lab:
        return "DRAFT label"
    addr = _sender_addr(headers.get("from", ""))
    if addr and (_OWN_DOMAIN_RE.search(addr) or _OWN_BRAND_RE.search(addr)):
        return "own sender"
    return None


def system_sender_reason(headers: dict[str, str]) -> str | None:
    frm = headers.get("from", "") or ""
    addr = _sender_addr(frm)
    local = addr.split("@", 1)[0] if "@" in addr else addr
    if local and _NOREPLY_LOCAL_RE.search(local):
        return "noreply sender"
    name = parseaddr(frm)[0] or ""
    if addr and _GOOGLE_SYSTEM_RE.search(addr) and (
        _GOOGLE_SYSTEM_NAME_RE.search(name) or "noreply" in local or "no-reply" in local
    ):
        return "google system notice"
    if _GOOGLE_SYSTEM_NAME_RE.search(name) and re.search(r"(?i)google", addr):
        return "google system notice"
    return None

def main() -> int:
    try:
        seen_state = oc.load_state("enquiry-seen.json", {"ids": []})
        seen = set(seen_state.get("ids") or [])
        listed = oc.gmail_get("/messages", {"q": "newer_than:3d", "maxResults": 50})
        messages = listed.get("messages") or []
        # paginate once if needed
        if listed.get("nextPageToken") and len(messages) >= 50:
            more = oc.gmail_get("/messages", {"q": "newer_than:3d", "maxResults": 50, "pageToken": listed["nextPageToken"]})
            messages.extend(more.get("messages") or [])
    except Exception as e:
        print(f"enquiry_triage error: {oc.redact_secrets(str(e))}", file=sys.stderr)
        print(oc.NO_REPLY)
        return 1

    posts = []
    new_ids = []
    for meta in messages:
        mid = meta.get("id")
        if not mid:
            continue
        # In DRY_RUN, rescan recent mail (including already-seen) and never save state.
        if mid in seen and not oc.DRY_RUN:
            continue
        if mid not in seen:
            new_ids.append(mid)
        try:
            # LUM-158: a comma-separated metadataHeaders string returns NO headers;
            # plain format=metadata returns all headers (incl. auto-reply ones).
            meta_msg = oc.gmail_get(f"/messages/{mid}", {"format": "metadata"})
        except Exception as e:
            print(f"enquiry get failed: {oc.redact_secrets(str(e))}", file=sys.stderr)
            continue
        headers = all_headers(meta_msg)
        labels = list(meta_msg.get("labelIds") or [])
        snippet = html_lib.unescape(meta_msg.get("snippet") or "")
        thread = meta_msg.get("threadId") or mid
        # LUM-158: never alert on our own sent/draft mail, automated system
        # notifications, or auto-replies / out-of-office messages.
        if own_mail_reason(labels, headers):
            continue
        if system_sender_reason(headers):
            continue
        if auto_reply_reason(headers, snippet):
            continue
        fresh_snippet = strip_quoted(snippet)
        blob = " ".join([headers.get("from", ""), headers.get("to", ""), headers.get("subject", ""), fresh_snippet])
        if is_skipped(blob):
            continue
        if not is_urgent(blob):
            continue
        # Urgent only: fetch the body (read-only). Treat it as untrusted text.
        body = ""
        try:
            full = oc.gmail_get(f"/messages/{mid}", {"format": "full"})
            body = gmail_text_body(full)
            if not labels:
                labels = list(full.get("labelIds") or [])
        except Exception as e:
            print(f"enquiry body failed: {oc.redact_secrets(str(e))}", file=sys.stderr)
        if own_mail_reason(labels, headers) or auto_reply_reason(headers, snippet, body):
            continue
        fresh_body = strip_quoted(body)
        if is_skipped(fresh_body):
            continue
        # The urgent keyword must be in the sender's own new text (or subject),
        # not only inside quoted earlier mail.
        if not is_urgent(" ".join([headers.get("subject", ""), fresh_snippet, fresh_body])):
            continue
        from_name, from_email = parseaddr(headers.get("from", ""))
        sender = clean_untrusted(from_name or from_email or headers.get("from", "") or "(unknown)")
        subject = clean_untrusted(headers.get("subject", "") or "(no subject)")
        snip = clean_untrusted(snippet)[:SNIPPET_LEN]
        contacts = extract_enquiry_contacts(body)
        posts.append(format_urgent_post(
            sender=sender, subject=subject, snip=snip, thread=thread, contacts=contacts,
        ))

    # Remember every processed id (including non-urgent / skipped) so we don't re-scan.
    if new_ids and not oc.DRY_RUN:
        ids = list(dict.fromkeys(list(seen_state.get("ids") or []) + new_ids))[-MAX_SEEN:]
        oc.save_state("enquiry-seen.json", {"ids": ids, "updated": oc.melbourne_now().isoformat()})

    if not posts:
        return oc.emit(None)
    body = "\n\n---\n\n".join(posts)
    return oc.emit(body)


if __name__ == "__main__":
    raise SystemExit(main())
