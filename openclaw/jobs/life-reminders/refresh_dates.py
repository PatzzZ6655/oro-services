#!/usr/bin/env python3
"""Build / refresh the 2026-2027 VIC public-holiday and DST cache.

Official sources (no signup):
- Business Victoria / vic.gov.au public-holiday iCal
- DataVic Important Dates CSV (data.vic.gov.au)
- vic.gov.au Daylight-saving iCal (may lag; gaps filled by the legal rule)

The legal rule in Victoria: DST starts first Sunday of October (2:00 AEST → 3:00 AEDT)
and ends first Sunday of April (3:00 AEDT → 2:00 AEST).
"""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime, timedelta
from pathlib import Path

import common as C

HOLIDAY_ICS = "https://www.vic.gov.au/sites/default/files/2026-06/Victorian-public-holiday-dates.ics"
DST_ICS = "https://www.vic.gov.au/sites/default/files/2025-04/Daylight-saving.ics"
DATES_CSV = (
    "https://discover.data.vic.gov.au/dataset/a8bc540d-181b-4fb5-8110-5fe52a04f6a7"
    "/resource/caaa47de-8626-46a6-aa28-3d948c15c5d9/download/important-dates-october-2026.csv"
)
BUSINESS_VIC_2026 = "https://business.vic.gov.au/business-information/public-holidays/victorian-public-holidays-2026"
BUSINESS_VIC_2027 = "https://business.vic.gov.au/business-information/public-holidays/victorian-public-holidays-2027"
CACHE_PATH = C.ROOT / "data" / "vic-dates-cache.json"
YEARS = (2026, 2027)


def first_sunday(year: int, month: int) -> date:
    d = date(year, month, 1)
    return d + timedelta(days=(6 - d.weekday()) % 7)


def parse_ics_events(text: str) -> list[tuple[date, str, str]]:
    events = []
    for ev in re.split(r"BEGIN:VEVENT", text)[1:]:
        def field(name: str) -> str:
            m = re.search(rf"{name}[;:]([^\r\n]+)", ev)
            if not m:
                return ""
            raw = m.group(1).strip()
            # Unfold simple VALUE=DATE:YYYYMMDD or TZID=...:YYYYMMDDT...
            if ":" in raw and name == "DTSTART":
                raw = raw.split(":")[-1]
            return raw.replace("\\n", " ").replace("\\,", ",")

        raw_dt = field("DTSTART")
        m = re.match(r"(\d{8})", raw_dt)
        if not m:
            continue
        d = datetime.strptime(m.group(1), "%Y%m%d").date()
        events.append((d, field("SUMMARY"), field("DESCRIPTION")))
    return events


def parse_csv_date(raw: str) -> date | None:
    raw = (raw or "").strip()
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


def merge_holiday(store: dict[str, dict], d: date, name: str, *, source: str, note: str = "") -> None:
    if d.year not in YEARS:
        return
    key = d.isoformat()
    item = store.setdefault(key, {"date": key, "name": name.strip(), "sources": [], "notes": []})
    if name.strip() and name.strip() not in item["name"]:
        # Prefer the first official name; append only if clearly different.
        if item["name"].lower() not in name.strip().lower() and name.strip().lower() not in item["name"].lower():
            item["name"] = f"{item['name']} / {name.strip()}"
    if source not in item["sources"]:
        item["sources"].append(source)
    if note and note not in item["notes"]:
        item["notes"].append(note)


def dst_item(d: date, kind: str, *, source: str, note: str = "") -> dict:
    if kind == "end":
        instruction = "请在凌晨 3:00 把时钟拨慢一小时（3:00 AEDT → 2:00 AEST）。"
        name = "夏令时结束"
    else:
        instruction = "请在凌晨 2:00 把时钟拨快一小时（2:00 AEST → 3:00 AEDT）。"
        name = "夏令时开始"
    return {
        "date": d.isoformat(),
        "type": kind,
        "name": name,
        "instruction": instruction,
        "sources": [source],
        "notes": [note] if note else [],
    }


def classify_dst(name: str, description: str, d: date) -> str:
    blob = f"{name} {description}".lower()
    if "end" in blob or "ends" in blob or "backward" in blob or "back one" in blob or "put back" in blob:
        return "end"
    if "begin" in blob or "start" in blob or "forward" in blob:
        return "start"
    return "end" if d.month == 4 else "start"


def build_cache(*, fetch: bool = True) -> dict:
    holidays: dict[str, dict] = {}
    dst: dict[str, dict] = {}
    errors: list[str] = []
    sources_ok: list[str] = []

    def add_dst(d: date, kind: str, source: str, note: str = "") -> None:
        if d.year not in YEARS:
            return
        key = d.isoformat()
        item = dst_item(d, kind, source=source, note=note)
        if key in dst:
            if source not in dst[key]["sources"]:
                dst[key]["sources"].append(source)
            if note and note not in dst[key]["notes"]:
                dst[key]["notes"].append(note)
        else:
            dst[key] = item

    if fetch:
        try:
            ics = C.http_get_retry(HOLIDAY_ICS).decode("utf-8", "replace")
            sources_ok.append(HOLIDAY_ICS)
            for d, name, desc in parse_ics_events(ics):
                merge_holiday(holidays, d, name, source="vic.gov.au public-holiday iCal", note=desc)
        except Exception as e:
            errors.append(f"holiday ics: {e}")

        try:
            ics = C.http_get_retry(DST_ICS).decode("utf-8", "replace")
            sources_ok.append(DST_ICS)
            for d, name, desc in parse_ics_events(ics):
                add_dst(d, classify_dst(name, desc, d), "vic.gov.au daylight-saving iCal", desc)
        except Exception as e:
            errors.append(f"dst ics: {e}")

        try:
            raw = C.http_get_retry(DATES_CSV).decode("utf-8-sig", "replace")
            sources_ok.append(DATES_CSV)
            for row in csv.DictReader(io.StringIO(raw)):
                d = parse_csv_date(row.get("important_date") or "")
                if not d:
                    continue
                typ = (row.get("dateType") or "").strip()
                name = (row.get("name") or "").strip()
                desc = (row.get("description") or "").strip()
                if typ == "PUBLIC_HOLIDAY":
                    merge_holiday(holidays, d, name, source="DataVic Important Dates CSV", note=desc)
                elif typ == "DAYLIGHT_SAVING":
                    add_dst(d, classify_dst(name, desc, d), "DataVic Important Dates CSV", desc)
        except Exception as e:
            errors.append(f"datavic csv: {e}")

    # Legal rule fills any missing DST change in the cache years.
    for year in YEARS:
        start = first_sunday(year, 10)
        end = first_sunday(year, 4)
        if end.isoformat() not in dst:
            add_dst(end, "end", "Victorian DST rule (first Sunday of April)", "filled because official file had a gap")
        if start.isoformat() not in dst:
            add_dst(start, "start", "Victorian DST rule (first Sunday of October)", "filled because official file had a gap")

    # 2027 AFL Friday is in the June 2026 vic.gov.au iCal, but not in the
    # Oct 2026 DataVic CSV / Business Victoria table (still may move).
    afl_2027 = "2027-09-25"
    if afl_2027 in holidays:
        srcs = holidays[afl_2027].get("sources") or []
        if "DataVic Important Dates CSV" not in srcs:
            holidays[afl_2027]["provisional"] = True
            note = "2027 AFL Grand Final Friday may change; confirm against Business Victoria closer to the date."
            if note not in holidays[afl_2027]["notes"]:
                holidays[afl_2027]["notes"].append(note)

    cache = {
        "timezone": "Australia/Melbourne",
        "years": list(YEARS),
        "fetched_at": C.melbourne_now().isoformat(timespec="seconds"),
        "sources": {
            "public_holidays_ics": HOLIDAY_ICS,
            "daylight_saving_ics": DST_ICS,
            "datavic_important_dates_csv": DATES_CSV,
            "business_vic_2026": BUSINESS_VIC_2026,
            "business_vic_2027": BUSINESS_VIC_2027,
        },
        "sources_fetched_ok": sources_ok,
        "fetch_errors": errors,
        "public_holidays": [holidays[k] for k in sorted(holidays)],
        "daylight_saving": [dst[k] for k in sorted(dst)],
    }
    C.save_json(CACHE_PATH, cache)
    return cache


def load_cache(*, refresh_if_older_days: int = 7, force: bool = False) -> dict:
    cache = C.load_json(CACHE_PATH, default=None)
    stale = True
    if isinstance(cache, dict) and cache.get("public_holidays") and cache.get("daylight_saving"):
        try:
            fetched = datetime.fromisoformat(cache["fetched_at"])
            if fetched.tzinfo is None:
                fetched = fetched.replace(tzinfo=C.MELBOURNE)
            age = C.melbourne_now() - fetched
            stale = age.days >= refresh_if_older_days
        except Exception:
            stale = True
    if force or cache is None or stale:
        try:
            return build_cache(fetch=True)
        except Exception as e:
            C.job_log("refresh_dates", f"refresh failed, using cache: {e}")
            if cache:
                return cache
            # Last resort: build from the DST rule only (no holidays).
            return build_cache(fetch=False)
    return cache


if __name__ == "__main__":
    cache = build_cache(fetch=True)
    print(
        f"cached {len(cache['public_holidays'])} holidays and "
        f"{len(cache['daylight_saving'])} DST changes; "
        f"errors={cache['fetch_errors']}"
    )
