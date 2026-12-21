#!/usr/bin/env python3
"""Family birthday reminders.

18:00 the day before (handled by evening.py) and 08:00 on the morning
of the day (this job).
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta
from pathlib import Path

import common as C

CONFIG_PATH = C.ROOT / "config" / "life.yaml"


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--date", help="Treat this Melbourne calendar date as today (YYYY-MM-DD).")
    p.add_argument("--log")
    p.add_argument("--lead", type=int, default=0, help="0 = today (morning); 1 = tomorrow (evening).")
    return p.parse_args()


def parse_month_day(raw: str, year: int) -> date | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        if len(raw) == 5 and raw[2] == "-":
            month, day = int(raw[:2]), int(raw[3:])
            return date(year, month, day)
        if "/" in raw and raw.count("/") == 1:
            day, month = (int(x) for x in raw.split("/"))
            return date(year, month, day)
        if len(raw) == 10 and raw[4] == "-" and raw[7] == "-":
            return date.fromisoformat(raw).replace(year=year)
        if raw.count("/") == 2:
            day, month, _year = (int(x) for x in raw.split("/"))
            return date(year, month, day)
    except ValueError:
        return None
    return None


def birthday_lines(cfg: dict, today: date, *, lead: int) -> list[str]:
    """Return reminder lines for birthdays on today+lead, or [] if disabled/none."""
    bday = cfg.get("birthdays") or {}
    if not bday.get("enabled"):
        return []
    people = bday.get("people") or []
    if not people:
        return []
    target = today + timedelta(days=lead)
    lines = []
    for person in people:
        name = (person.get("name") or "").strip()
        if not name:
            continue
        when = parse_month_day(str(person.get("date") or ""), target.year)
        if when != target:
            continue
        if lead == 0:
            lines.append(f"提醒：今天（{C.format_day(today)}）是{name}的生日。")
        else:
            lines.append(f"提醒：明天（{C.format_day(when)}）是{name}的生日。")
    return lines


def format_message(cfg: dict, today: date, *, lead: int = 0) -> str | None:
    lines = birthday_lines(cfg, today, lead=lead)
    return "\n".join(lines) if lines else None


def main() -> int:
    args = parse_args()
    today = date.fromisoformat(args.date) if args.date else C.melbourne_now().date()
    cfg = C.load_yaml(CONFIG_PATH)
    log = Path(args.log) if args.log else (C.ROOT / "dryrun" / f"birthdays-{today.isoformat()}.txt" if args.dry_run else None)
    try:
        msg = format_message(cfg, today, lead=args.lead)
    except Exception as e:
        C.job_log("birthdays", str(e))
        return C.emit(None, dry_run=args.dry_run, log_path=log)
    return C.emit(msg, dry_run=args.dry_run, log_path=log)


if __name__ == "__main__":
    raise SystemExit(main())
