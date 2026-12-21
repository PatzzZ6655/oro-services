#!/usr/bin/env python3
"""18:00 Melbourne evening reminders: VIC public holidays, DST, optional bins.

Silent (NO_REPLY) when nothing applies tomorrow. Also includes
birthday-eve reminders when birthdays are enabled. School-zone reminders
are intentionally not included.
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta
from pathlib import Path

import common as C
import birthdays
import refresh_dates

CONFIG_PATH = C.ROOT / "config" / "life.yaml"


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--date", help="Treat this Melbourne calendar date as today (YYYY-MM-DD).")
    p.add_argument("--log", help="Dry-run output path.")
    p.add_argument("--force-bins", action="store_true",
                   help="Treat bins as enabled, for dry-run before flipping the config.")
    return p.parse_args()


def today_from_args(args: argparse.Namespace) -> date:
    if args.date:
        return date.fromisoformat(args.date)
    return C.melbourne_now().date()


def holidays_tomorrow(cache: dict, tomorrow: date) -> list[dict]:
    key = tomorrow.isoformat()
    return [h for h in cache.get("public_holidays") or [] if h.get("date") == key]


def dst_tomorrow(cache: dict, tomorrow: date) -> dict | None:
    key = tomorrow.isoformat()
    for item in cache.get("daylight_saving") or []:
        if item.get("date") == key:
            return item
    return None


def weekday_match(cfg: dict | None, day: date) -> bool:
    if not cfg:
        return False
    wd = cfg.get("weekday")
    if wd is None or wd == "":
        return False
    return int(wd) == day.weekday()


def in_fortnight(cfg: dict | None, day: date) -> bool:
    if not weekday_match(cfg, day):
        return False
    start_raw = (cfg or {}).get("fortnight_start")
    if not start_raw:
        # If only a weekday is set (weekly service), treat every matching weekday as a hit.
        return True
    start = date.fromisoformat(str(start_raw))
    return (day - start).days % 14 == 0


def bin_messages(cfg: dict, tomorrow: date, *, holidays: list[dict] | None = None,
                 force: bool = False) -> list[str]:
    bins = cfg.get("bins") or {}
    if not (bins.get("enabled") or force):
        return []
    council = (bins.get("council") or "").strip() or "（尚未填写 council）"
    bits: list[str] = []
    # Red and yellow are fortnightly and must not both fire on the same week.
    if in_fortnight(bins.get("recycling"), tomorrow):
        bits.append("黄桶（可回收）")
    if in_fortnight(bins.get("general"), tomorrow):
        bits.append("红桶（一般垃圾）")
    if in_fortnight(bins.get("green"), tomorrow):
        bits.append("绿桶（厨余/花园）")
    hard_notes = []
    for window in bins.get("hard_rubbish") or []:
        try:
            start = date.fromisoformat(str(window.get("start")))
            end = date.fromisoformat(str(window.get("end") or window.get("start")))
        except Exception:
            continue
        if start <= tomorrow <= end:
            note = (window.get("note") or "").strip()
            hard_notes.append(note or f"{start.isoformat()} 至 {end.isoformat()}")
    lines = []
    if bits:
        line = f"明天（{C.format_day(tomorrow)}）是收垃圾日（{'、'.join(bits)}）。"
        if holidays:
            names = "、".join(h.get("name") or "公共假日" for h in holidays)
            line += f"明天是公共假日（{names}），但仍按原日收桶，不要提前或推迟。"
        lines.append(line)
    if hard_notes:
        lines.append(f"明天处于大件垃圾收运窗口：{'; '.join(hard_notes)}。")
    return lines



def holiday_footnote(h: dict) -> str:
    if h.get("provisional"):
        return ""
    note = " ".join(h.get("notes") or []).lower()
    if "alternate local holiday" in note:
        return "（全州放假，部分非都会区议会可另定当地假日）"
    if "additional public holiday" in note:
        return "（补假）"
    if "no replacement holiday" in note:
        return "（周末不补假）"
    return ""

def format_message(cfg: dict, cache: dict, today: date) -> str | None:
    tomorrow = today + timedelta(days=1)
    parts: list[str] = []

    cal_on = (cfg.get("calendar") or {}).get("enabled", True)
    if cal_on:
        for h in holidays_tomorrow(cache, tomorrow):
            extra = holiday_footnote(h)
            parts.append(
                f"提醒：明天（{C.format_day(tomorrow)}）是维州公共假日：{h['name']}{extra}。"
            )
        dst = dst_tomorrow(cache, tomorrow)
        if dst:
            parts.append(
                f"提醒：明天（{C.format_day(tomorrow)}）{dst['name']}。"
                f"{dst.get('instruction') or ''}"
            )

    parts.extend(f"提醒：{line}" for line in bin_messages(cfg, tomorrow, holidays=holidays_tomorrow(cache, tomorrow) if cal_on else None))
    parts.extend(birthdays.birthday_lines(cfg, today, lead=1))
    if not parts:
        return None
    # Deduplicate identical lines while keeping order.
    seen = set()
    uniq = []
    for line in parts:
        if line not in seen:
            seen.add(line)
            uniq.append(line)
    return "\n".join(uniq)


def main() -> int:
    args = parse_args()
    today = today_from_args(args)
    cfg = C.load_yaml(CONFIG_PATH)
    try:
        cache = refresh_dates.load_cache()
        if args.force_bins:
            cfg.setdefault('bins', {})['enabled'] = True
        msg = format_message(cfg, cache, today)
    except Exception as e:
        C.job_log("evening", str(e))
        return C.emit(None, dry_run=args.dry_run, log_path=_log_path(args, today))
    return C.emit(msg, dry_run=args.dry_run, log_path=_log_path(args, today))


def _log_path(args: argparse.Namespace, today: date) -> Path | None:
    if args.log:
        return Path(args.log)
    if args.dry_run:
        return C.ROOT / "dryrun" / f"evening-{today.isoformat()}.txt"
    return None


if __name__ == "__main__":
    raise SystemExit(main())
