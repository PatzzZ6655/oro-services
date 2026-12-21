#!/usr/bin/env python3
"""Melbourne severe-weather check at ~06:30 and ~17:00 Melbourne.

Posts to Slack only when at least one of these applies to Greater Melbourne:
- heavy rain
- forecast max >= 35°C
- hail
- dense / thick / heavy fog
- a severe weather (or severe thunderstorm) warning covering Greater Melbourne

Normal days stay silent (NO_REPLY). Does not post marine-only or distant
river-flood warnings.

Sources (free public BOM products, no signup):
- https://reg.bom.gov.au/fwo/IDV10450.xml  Melbourne city / metro forecast
- https://reg.bom.gov.au/fwo/IDZ00059.warnings_vic.xml  Victoria warnings RSS
"""
from __future__ import annotations

import argparse
import hashlib
import re
import xml.etree.ElementTree as ET
from datetime import date, datetime
from pathlib import Path

import common as C

FORECAST_URL = "https://reg.bom.gov.au/fwo/IDV10450.xml"
WARNINGS_URL = "https://reg.bom.gov.au/fwo/IDZ00059.warnings_vic.xml"
MELBOURNE_AAC = "VIC_PT042"
METRO_AAC = "VIC_ME001"
STATE_PATH = C.STATE_DIR / "weather-last.json"

HEAT_C = 35

# Greater Melbourne / metro area cues in warning titles and links.
MELBOURNE_AREA_RE = re.compile(
    r"\b(greater\s+melbourne|melbourne(?:\s+metro)?|metropolitan|"
    r"central\s+district|port\s+phillip|"
    r"doncaster|box\s+hill|glen\s+waverley|dandenong|watsonia|"
    r"scoresby|tullamarine|frankston|geelong\s+and\s+melbourne|"
    r"eastern\s+suburbs|south[-\s]?east(?:ern)?\s+suburbs|"
    r"western\s+metro|eastern\s+metro|northern\s+metro|southern\s+metro)\b",
    re.I,
)

# Warnings that are not "severe weather for Greater Melbourne" on their own.
IGNORE_WARNING_RE = re.compile(
    r"(marine\s+wind|coastal\s+waters|sheep\s+graziers|frost\s+warning|"
    r"bushwalker|road\s+weather|final\s+flood\s+watch)",
    re.I,
)

HEAVY_RAIN_RE = re.compile(
    r"(heavy\s+rain|heavy\s+shower|heavy\s+falls|torrential|"
    r"flash\s+flood|flooding\s+rain|intense\s+rain)",
    re.I,
)
HAIL_RE = re.compile(r"\b(hail|damaging\s+hail|giant\s+hail)\b", re.I)
DENSE_FOG_RE = re.compile(r"\b(dense|thick|heavy)\s+fog\b", re.I)
SEVERE_WARN_RE = re.compile(
    r"(severe\s+weather\s+warning|severe\s+thunderstorm\s+warning|"
    r"severe\s+weather|severe\s+thunderstorm)",
    re.I,
)


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--date")
    p.add_argument("--slot", choices=["morning", "evening", "auto"], default="auto")
    p.add_argument("--fixture-forecast")
    p.add_argument("--fixture-warnings")
    p.add_argument("--log")
    p.add_argument("--ignore-dedupe", action="store_true")
    return p.parse_args()


def slot_for(now: datetime, requested: str) -> str:
    if requested != "auto":
        return requested
    return "morning" if now.hour < 12 else "evening"


def text_of(el) -> str:
    return "".join(el.itertext()).strip()


def parse_forecast(xml_bytes: bytes) -> dict:
    root = ET.fromstring(xml_bytes)
    metro_text: list[tuple[str, str]] = []
    days: list[dict] = []
    melbourne_area = None
    metro_area = None
    for area in root.iter("area"):
        aac = area.get("aac") or ""
        if aac == MELBOURNE_AAC:
            melbourne_area = area
        elif aac == METRO_AAC:
            metro_area = area

    if metro_area is not None:
        for fp in metro_area.findall("forecast-period"):
            start = (fp.get("start-time-local") or "")[:10]
            for el in fp:
                if el.get("type") in {"forecast", "precis"}:
                    metro_text.append((start, text_of(el)))

    source_area = melbourne_area if melbourne_area is not None else metro_area
    if source_area is not None:
        for fp in source_area.findall("forecast-period"):
            start = fp.get("start-time-local") or ""
            day = {
                "start": start,
                "date": start[:10],
                "precis": "",
                "forecast": "",
                "max": None,
                "min": None,
                "rain_range": "",
                "pop": "",
            }
            for el in fp:
                typ = el.get("type") or ""
                val = text_of(el)
                if typ == "precis":
                    day["precis"] = val
                elif typ == "forecast":
                    day["forecast"] = val
                elif typ == "air_temperature_maximum":
                    try:
                        day["max"] = int(float(val))
                    except ValueError:
                        pass
                elif typ == "air_temperature_minimum":
                    try:
                        day["min"] = int(float(val))
                    except ValueError:
                        pass
                elif typ == "precipitation_range":
                    day["rain_range"] = val
                elif typ == "probability_of_precipitation":
                    day["pop"] = val
            days.append(day)
    return {"metro_text": metro_text, "days": days}


def parse_warnings(xml_bytes: bytes) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    items = []
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        desc = (item.findtext("description") or "").strip()
        items.append({"title": title, "link": link, "description": desc})
    return items


def rain_mm_upper(range_text: str) -> int | None:
    nums = [int(n) for n in re.findall(r"\d+", range_text or "")]
    return max(nums) if nums else None


def relevant_days(forecast: dict, today: date, slot: str) -> list[dict]:
    out = []
    for day in forecast.get("days") or []:
        try:
            d = date.fromisoformat(day["date"])
        except Exception:
            continue
        if slot == "morning" and d == today:
            out.append(day)
        elif slot == "evening" and d in {today, today.fromordinal(today.toordinal() + 1)}:
            # evening: remaining today + tomorrow
            out.append(day)
    # Attach matching metro narrative
    by_date = {d: t for d, t in forecast.get("metro_text") or []}
    for day in out:
        day = day  # already a dict
        if not day.get("forecast"):
            day["forecast"] = by_date.get(day["date"], "")
    return out


def warning_is_melbourne_severe(item: dict) -> bool:
    blob = " ".join([item.get("title") or "", item.get("description") or "", item.get("link") or ""])
    if IGNORE_WARNING_RE.search(blob) and not SEVERE_WARN_RE.search(blob):
        return False
    if not MELBOURNE_AREA_RE.search(blob):
        return False
    # Severe weather / severe thunderstorm, or warnings that themselves
    # name hail / heavy rain / dense fog for Melbourne.
    if SEVERE_WARN_RE.search(blob) or HAIL_RE.search(blob) or HEAVY_RAIN_RE.search(blob) or DENSE_FOG_RE.search(blob):
        return True
    return False


def collect_triggers(forecast: dict, warnings: list[dict], today: date, slot: str) -> list[str]:
    triggers: list[str] = []
    days = relevant_days(forecast, today, slot)
    tomorrow = date.fromordinal(today.toordinal() + 1)
    for day in days:
        label = "今天" if day["date"] == today.isoformat() else (
            "明天" if day["date"] == tomorrow.isoformat() else day["date"]
        )
        blob = " ".join([day.get("precis") or "", day.get("forecast") or "", day.get("rain_range") or ""])
        if day.get("max") is not None and day["max"] >= HEAT_C:
            triggers.append(f"{label}墨尔本预报最高气温 {day['max']}°C（≥35°C）。注意防暑。")
        if HEAVY_RAIN_RE.search(blob) or (rain_mm_upper(day.get("rain_range") or "") or 0) >= 30:
            extra = f"（{day['rain_range']}）" if day.get("rain_range") else ""
            precis = day.get("precis") or day.get("forecast") or "大雨"
            triggers.append(f"{label}预报有大雨{extra}：{precis}")
        if HAIL_RE.search(blob):
            triggers.append(f"{label}预报可能有冰雹：{day.get('precis') or day.get('forecast')}")
        if DENSE_FOG_RE.search(blob):
            triggers.append(f"{label}预报有浓雾：{day.get('precis') or day.get('forecast')}")

    for item in warnings:
        if warning_is_melbourne_severe(item):
            title = re.sub(r"^\d{1,2}/\d{1,2}:\d{2}\s+\w+\s+", "", item["title"]).strip()
            triggers.append(f"大墨尔本地区警告：{title}")
    # de-dupe
    seen = set()
    uniq = []
    for t in triggers:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq


def fingerprint(triggers: list[str], today: date) -> str:
    blob = today.isoformat() + "\n" + "\n".join(triggers)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


def format_message(triggers: list[str], now: datetime, slot: str, forecast: dict) -> str:
    stamp = now.strftime("%Y-%m-%d %H:%M %Z")
    period = "早间" if slot == "morning" else "傍晚"
    # Include today's precis for context when available.
    precis = ""
    for day in forecast.get("days") or []:
        if day.get("date") == now.date().isoformat() and day.get("precis"):
            precis = day["precis"]
            break
    lines = [f"天气提醒（墨尔本{period}，{stamp}）"]
    lines.extend(f"• {t}" for t in triggers)
    return "\n".join(lines)


def load_xml(args: argparse.Namespace, url: str, fixture_attr: str) -> bytes:
    path = getattr(args, fixture_attr)
    if path:
        return Path(path).read_bytes()
    return C.http_get_retry(url, timeout=30, retries=1)


def main() -> int:
    args = parse_args()
    now = C.melbourne_now()
    if args.date:
        # Keep the clock time, replace the date.
        d = date.fromisoformat(args.date)
        now = now.replace(year=d.year, month=d.month, day=d.day)
    today = now.date()
    slot = slot_for(now, args.slot)
    log = Path(args.log) if args.log else (C.ROOT / "dryrun" / f"weather-{today.isoformat()}-{slot}.txt" if args.dry_run else None)
    try:
        forecast = parse_forecast(load_xml(args, FORECAST_URL, "fixture_forecast"))
        warnings = parse_warnings(load_xml(args, WARNINGS_URL, "fixture_warnings"))
        triggers = collect_triggers(forecast, warnings, today, slot)
        if not triggers:
            return C.emit(None, dry_run=args.dry_run, log_path=log)
        fp = fingerprint(triggers, today)
        if not args.ignore_dedupe and not args.dry_run:
            prev = C.load_json(STATE_PATH, default={}) or {}
            if prev.get("date") == today.isoformat() and prev.get("fingerprint") == fp:
                return C.emit(None, dry_run=args.dry_run, log_path=log)
            C.save_json(STATE_PATH, {"date": today.isoformat(), "fingerprint": fp, "slot": slot, "triggers": triggers})
        msg = format_message(triggers, now, slot, forecast)
        return C.emit(msg, dry_run=args.dry_run, log_path=log)
    except Exception as e:
        C.job_log("weather", str(e))
        return C.emit(None, dry_run=args.dry_run, log_path=log)


if __name__ == "__main__":
    raise SystemExit(main())
