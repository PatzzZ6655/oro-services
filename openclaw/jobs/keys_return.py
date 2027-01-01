#!/usr/bin/env python3
"""Daily 🔑 keys-return reminder at 09:00 Melbourne.

Vacant jobs that are completed but whose keys have not been returned yet.
One line per job with a Google Maps link to the agency office.
Silent (NO_REPLY) when nothing is open. Stops per job when Keys Returned is ticked.
"""
from __future__ import annotations

import os
import urllib.parse
from datetime import date, datetime

import oro_common as oc

QUERY = {"filter": {"and": [
    {"property": "Vacant Collect Keys", "checkbox": {"equals": True}},
    {"property": "Completed At", "date": {"is_not_empty": True}},
    {"property": "Keys Returned", "checkbox": {"equals": False}},
]}}


def day_from_env() -> date:
    raw = os.environ.get("ROUTE_DATE") or os.environ.get("JOB_DATE")
    if raw:
        return date.fromisoformat(raw)
    return oc.melbourne_now().date()


def _plain(props: dict, name: str):
    return oc.notion_plain(props.get(name))


def agency_info(customer_id: str | None) -> tuple[str, str]:
    """(agency name, office address) from the job's Customer page."""
    if not customer_id:
        return "", ""
    try:
        page = oc.notion_request(f"/pages/{customer_id}", method="GET")
    except Exception as e:
        oc.job_log("keys_return", oc.redact_secrets(str(e)))
        return "", ""
    props = page.get("properties") or {}
    company = (_plain(props, "Company") or "").strip()
    title = ""
    for p in props.values():
        if p.get("type") == "title":
            title = oc.notion_plain(p) or ""
    office = (_plain(props, "Address") or "").strip()
    return (company or title.strip()), oc.clean_address(office)


def _own_keys_jobs() -> tuple[list[dict], set[str], bool]:
    """Post-7-Dec and native jobs from the own database, plus the ids they replace in Notion."""
    listed, authoritative = oc.fetch_cutoff_snapshot()
    own = listed if authoritative else [j for j in listed if j.get("source") == "own"]
    ids = {oc._id_key(j.get("id")) for j in own}
    items: list[dict] = []
    for j in own:
        if not j.get("vacantCollectKeys") and not j.get("vacant"):
            continue
        done = (j.get("completedAt") or "").strip()
        if not j.get("migrationHold") and (not done or j.get("keysReturned")):
            continue
        title = j.get("title") or ""
        parsed = oc.parse_job_title(title)
        items.append({
            "brand": oc._brand_label(j.get("brand")),
            "migrationHold": bool(j.get("migrationHold")),
            "title": title,
            "address": oc.clean_address(j.get("address") or parsed["address"]),
            "agency": (j.get("agency") or "").strip() or (parsed.get("customer") or "").strip(),
            "office": oc.clean_address(j.get("agencyAddress") or ""),
            "completed": done[:10],
        })
    return items, ids, authoritative


def keys_jobs() -> list[dict]:
    # Only a successful authoritative snapshot can represent zero reminders.
    # Let main report a failed read as a non-zero exit without posting or updating anything.
    items, own_ids, authoritative = _own_keys_jobs()
    if authoritative:
        items.sort(key=lambda it: (it["brand"], it["completed"], it["address"]))
        oc.job_log("keys_return", f"authority=n2-v1 snapshot_ok candidates={len(items)}")
        return items
    for brand, sid in oc.NOTION_JOBS.items():
        cursor = None
        while True:
            # Only jobs created before 8 December 2026 Melbourne stay on Notion.
            payload = dict(QUERY, page_size=100)
            payload["filter"] = {"and": list(QUERY["filter"]["and"]) + [
                {"timestamp": "created_time", "created_time": {"before": oc.CUTOFF_NEXT_DAY_UTC}},
            ]}
            if cursor:
                payload["start_cursor"] = cursor
            data = oc.notion_request(f"/data_sources/{sid}/query", payload)
            for page in data.get("results") or []:
                if oc._id_key(page.get("id")) in own_ids:
                    continue  # post-cutoff job: the own database is the source
                props = page.get("properties") or {}
                title = _plain(props, "Job") or ""
                parsed = oc.parse_job_title(title)
                roll = _plain(props, "Property Address (rollup)") or _plain(props, "Address Rollup")
                if isinstance(roll, list):
                    roll = next((x for x in roll if x), None)
                cust_ids = oc.relation_page_ids(props.get("Customer"), page_id=page.get("id"))
                agency, office = agency_info(cust_ids[0] if cust_ids else None)
                done = (_plain(props, "Completed At") or {}).get("start") or ""
                items.append({
                    "brand": brand,
                    "title": title,
                    "address": oc.clean_address(roll or parsed["address"]),
                    "agency": agency or (parsed.get("customer") or "").strip(),
                    "office": office,
                    "completed": done[:10],
                })
            if not data.get("has_more"):
                break
            cursor = data.get("next_cursor")
    items.sort(key=lambda it: (it["brand"], it["completed"], it["address"]))
    return items


def fmt_completed(iso: str) -> str:
    try:
        d = datetime.strptime(iso[:10], "%Y-%m-%d")
        return f"{d.day} {d.strftime('%b')}"
    except Exception:
        return iso or "?"


def format_line(it: dict) -> str:
    if it.get("migrationHold"):
        return f"• ⚠ Keys-return review required: {oc.slack_label_escape(oc.short_address(it['address']) or '(job)')}. Verify in ORO before action."
    addr = it["address"] or "（无地址）"
    short = oc.short_address(it["address"]) or addr
    place = oc.slack_label_escape(short)
    agency = oc.slack_mrkdwn_escape(it["agency"]) or "agency"
    if it["office"]:
        url = oc.maps_search_url(it["office"]).replace("&", "&amp;")
        office_bit = f"{agency} 🗺️ <{url}|{oc.slack_label_escape(oc.short_address(it['office']) or it['office'])}>"
    else:
        office_bit = f"{agency} ⚠ office address needed"
    return (f"• 🔑 Return keys: {place} → {office_bit} "
            f"(completed {fmt_completed(it['completed'])}) ☐ Keys returned")


def format_message(day: date, items: list[dict]) -> str | None:
    if not items:
        return None
    lines = [f"*Keys to Return · {oc.format_day(day)}*", ""]
    for brand, group in oc.items_by_company(items):
        lines.append(f"*{oc.company_section_title(brand)}*（{len(group)}）")
        lines.extend(format_line(it) for it in group)
        lines.append("")
    lines.append("_Tick Keys Returned on the job to stop this reminder._")
    return "\n".join(lines).strip()


def main() -> int:
    day = day_from_env()
    try:
        msg = format_message(day, keys_jobs())
    except Exception as e:
        oc.job_log("keys_return", oc.redact_secrets(str(e)))
        print(oc.NO_REPLY)
        return 1
    return oc.emit(msg)


if __name__ == "__main__":
    raise SystemExit(main())
