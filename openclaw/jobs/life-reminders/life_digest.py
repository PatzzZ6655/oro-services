#!/usr/bin/env python3
"""LUM-82: merge morning (07:00) and evening (18:00) Life reminders into one digest.

Prepared only. Not wired to cron and not posted to Telegram or Slack.
Calls existing weather / birthdays / evening / fuel modules for content
(does not run their .sh wrappers, so nothing is dual-written).

Usage:
  python3 life_digest.py --slot am [--date YYYY-MM-DD] [--dry-run]
  python3 life_digest.py --slot pm [--date YYYY-MM-DD] [--dry-run]

Stdout is the digest, or NO_REPLY when there is nothing to say.
A severe BOM warning sets severe=1 on the meta line (stderr). That should
be sent 🔔; routine weather stays 🔇. Cron wiring comes later.
"""
from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

import birthdays
import common as C
import evening
import fuel
import refresh_dates
import weather

CONFIG_PATH = C.ROOT / "config" / "life.yaml"
FUEL_CONFIG = C.ROOT / "config" / "fuel.yaml"
MAX_ITEMS = 4
BOM_LINK_RE = re.compile(r"(https?://\S+)")


@dataclass
class DigestItem:
    line: str
    button: dict[str, str] | None = None
    severe: bool = False


@dataclass
class Digest:
    slot: str
    today: date
    title: str
    items: list[DigestItem] = field(default_factory=list)
    severe: bool = False

    def text(self) -> str | None:
        if not self.items:
            return None
        lines = [self.title]
        for item in self.items[:MAX_ITEMS]:
            lines.append(item.line)
        return "\n".join(lines)


def weekday_zh(d: date) -> str:
    return C.format_day(d)  # e.g. 12月7日周一


def title_for(slot: str, today: date) -> str:
    if slot == "am":
        return f"🌅 *今日 Life · {weekday_zh(today)}*"
    tomorrow = today + timedelta(days=1)
    return f"🌙 *明天 Life · {weekday_zh(tomorrow)}*"


def _compact_weather_triggers(triggers: list[str]) -> tuple[list[DigestItem], bool]:
    items: list[DigestItem] = []
    severe = False
    for raw in triggers:
        button = None
        is_severe = "大墨尔本地区警告" in raw or "BOM 已发布" in raw or "警告" in raw
        if is_severe:
            severe = True
            title = BOM_LINK_RE.sub("", raw).strip()
            title = title.replace("BOM 已发布针对大墨尔本地区的警告：", "").strip()
            title = title.replace("大墨尔本地区警告：", "").strip()
            line = f"⚠️ 大墨尔本地区警告：{title}" if title else "⚠️ 大墨尔本地区警告"
            items.append(DigestItem(line=line, button=button, severe=True))
            continue
        if "冰雹" in raw:
            items.append(DigestItem(line=f"🌧 {raw}"))
        elif "大雨" in raw:
            items.append(DigestItem(line=f"🌧 {raw}"))
        elif "°C" in raw or "气温" in raw:
            items.append(DigestItem(line=f"🌡️ {raw}"))
        elif "浓雾" in raw:
            items.append(DigestItem(line=f"🌫 {raw}"))
        else:
            items.append(DigestItem(line=f"☁️ {raw}"))
    # Keep severe first, then at most two weather lines overall if we need room.
    items.sort(key=lambda it: 0 if it.severe else 1)
    return items, severe


def collect_weather(today: date, slot: str, args: argparse.Namespace) -> list[DigestItem]:
    weather_slot = "morning" if slot == "am" else "evening"
    try:
        forecast = weather.parse_forecast(
            weather.load_xml(args, weather.FORECAST_URL, "fixture_forecast")
        )
        warnings = weather.parse_warnings(
            weather.load_xml(args, weather.WARNINGS_URL, "fixture_warnings")
        )
        triggers = weather.collect_triggers(forecast, warnings, today, weather_slot)
    except Exception as e:
        C.job_log("life_digest", f"weather skipped: {type(e).__name__}")
        return []
    items, _severe = _compact_weather_triggers(triggers)
    return items


def collect_birthdays(cfg: dict, today: date, slot: str) -> list[DigestItem]:
    lead = 0 if slot == "am" else 1
    items: list[DigestItem] = []
    for line in birthdays.birthday_lines(cfg, today, lead=lead):
        # 例："提醒：今天（M月D日周X）是<家人>的生日。" → "🎂 今天是<家人>生日"
        text = line.replace("提醒：", "").strip()
        text = text.replace("的生日。", "生日").replace("的生日", "生日")
        items.append(DigestItem(line=f"🎂 {text}"))
    return items


def collect_evening(cfg: dict, today: date) -> list[DigestItem]:
    """Holidays, DST, bins. Birthday-eve is collected separately so it gets a cake emoji."""
    tomorrow = today + timedelta(days=1)
    items: list[DigestItem] = []
    try:
        cache = refresh_dates.load_cache()
    except Exception as e:
        C.job_log("life_digest", f"evening cache skipped: {type(e).__name__}")
        return items
    cal_on = (cfg.get("calendar") or {}).get("enabled", True)
    if cal_on:
        for h in evening.holidays_tomorrow(cache, tomorrow):
            extra = evening.holiday_footnote(h)
            items.append(DigestItem(line=f"🏖 公共假日：{h['name']}{extra}"))
        dst = evening.dst_tomorrow(cache, tomorrow)
        if dst:
            inst = (dst.get("instruction") or "").strip()
            line = f"🕐 {dst['name']}"
            if inst:
                line = f"{line}。{inst}"
            items.append(DigestItem(line=line))
    for raw in evening.bin_messages(
        cfg,
        tomorrow,
        holidays=evening.holidays_tomorrow(cache, tomorrow) if cal_on else None,
    ):
        text = raw.replace("提醒：", "").strip()
        items.append(DigestItem(line=f"🗑 {text}"))
    return items


def collect_fuel(today: date, *, dry_run: bool, fixture: str | None) -> list[DigestItem]:
    try:
        cfg = C.load_yaml(FUEL_CONFIG)
    except Exception:
        return []
    if not cfg.get("enabled"):
        return []
    # Fuel stays disabled until the Service Victoria Consumer ID is in place.
    # When it is enabled, keep the digest to one line (cheapest of each type).
    try:
        if fixture:
            import json
            payload = json.loads(Path(fixture).read_text(encoding="utf-8"))
        elif dry_run and not fuel.load_consumer_id(cfg):
            sample = C.ROOT / "fixtures" / "fuel-sample.json"
            if not sample.exists():
                return []
            import json
            payload = json.loads(sample.read_text(encoding="utf-8"))
        else:
            if not fuel.load_consumer_id(cfg):
                return []
            payload = fuel.fetch_live(cfg)
        types = fuel.configured_types(cfg)
        suburbs = fuel.suburb_set(cfg)
        bits: list[str] = []
        cheapest_name = ""
        for code in types:
            rows = fuel.filter_rows(fuel.iter_prices(payload), code, suburbs, cfg)
            if not rows:
                continue
            top = sorted(rows, key=lambda r: r.get("cents") or 10**9)[0]
            dollars = top["cents"] / 100.0
            label = "U91" if code == "U91" else ("Diesel" if code == "DSL" else ("Premium Diesel" if code == "PDSL" else code))
            bits.append(f"{label} ${dollars:.3f}")
            if not cheapest_name:
                cheapest_name = top.get("name") or top.get("brand") or ""
        if not bits:
            return []
        line = f"⛽ 油价 · {' / '.join(bits)}"
        if cheapest_name:
            line += f" · 最便宜：{cheapest_name}"
        return [DigestItem(line=line)]
    except Exception as e:
        C.job_log("life_digest", f"fuel skipped: {type(e).__name__}")
        return []


def build_digest(slot: str, today: date, args: argparse.Namespace) -> Digest:
    cfg = C.load_yaml(CONFIG_PATH)
    digest = Digest(slot=slot, today=today, title=title_for(slot, today))
    items: list[DigestItem] = []
    if slot == "am":
        items.extend(collect_weather(today, slot, args))
        items.extend(collect_birthdays(cfg, today, slot))
        items.extend(collect_fuel(today, dry_run=args.dry_run, fixture=args.fixture_fuel))
    else:
        items.extend(collect_evening(cfg, today))
        items.extend(collect_birthdays(cfg, today, slot))
        items.extend(collect_weather(today, slot, args))
    # Severe first, then keep at most MAX_ITEMS.
    items.sort(key=lambda it: 0 if it.severe else 1)
    digest.items = items[:MAX_ITEMS]
    digest.severe = any(it.severe for it in digest.items)
    return digest


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--slot", choices=["am", "pm"], required=True)
    p.add_argument("--date", help="Treat this Melbourne calendar date as today (YYYY-MM-DD).")
    p.add_argument("--dry-run", action="store_true", help="Do not write weather/fuel state. Still prints the digest.")
    p.add_argument("--fixture-forecast")
    p.add_argument("--fixture-warnings")
    p.add_argument("--fixture-fuel")
    p.add_argument("--log")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    today = date.fromisoformat(args.date) if args.date else C.melbourne_now().date()
    # Namespace compatibility with weather.load_xml (fixture_forecast / fixture_warnings).
    digest = build_digest(args.slot, today, args)
    text = digest.text()
    meta = f"LIFE_DIGEST slot={args.slot} items={len(digest.items)} severe={int(digest.severe)}"
    if digest.severe:
        meta += " notify=loud"
    else:
        meta += " notify=silent"
    buttons = [it.button for it in digest.items if it.button]
    if buttons:
        import json
        meta += " buttons=" + json.dumps(buttons, ensure_ascii=False)
    print(meta, file=sys.stderr)
    shown = text.strip() if text and text.strip() else None
    if args.log:
        path = Path(args.log)
        C.ensure_dir(path.parent)
        path.write_text((shown or "NO_REPLY") + "\n", encoding="utf-8")
    print(shown if shown else "NO_REPLY")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
