#!/usr/bin/env python3
"""Calendar conflict check. Usage: calendar_conflict.py today|tomorrow"""
from __future__ import annotations

import hashlib
import os
import sys
from datetime import date, timedelta

import oro_common as oc

BUFFER_MIN = 15


def target_day() -> tuple[date, str]:
    raw = (os.environ.get("JOB_DATE") or "").strip()
    which = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("CONFLICT_WHICH") or "today").lower()
    if raw:
        d = date.fromisoformat(raw)
        label = "今天" if d == oc.melbourne_now().date() else ("明天" if d == oc.melbourne_now().date() + timedelta(days=1) else d.isoformat())
        return d, label
    today = oc.melbourne_now().date()
    if which == "tomorrow":
        return today + timedelta(days=1), "明天"
    return today, "今天"


def job_type_hint(stop: dict) -> str:
    bits = [stop.get("status"), stop.get("work"), stop.get("event_summary")]
    text = " / ".join(b.strip() for b in bits if b and str(b).strip())
    text = text.replace("_Schedule Updated", "").strip()
    return text[:80] if text else "未知类型"


def main() -> int:
    day, label = target_day()
    try:
        stops = oc.build_stops(day)
    except Exception as e:
        print(f"calendar_conflict error: {oc.redact_secrets(str(e))}", file=sys.stderr)
        print(oc.NO_REPLY)
        return 1

    missing = [s for s in stops if s.get("missing_end") or not s.get("end")]
    timed = [s for s in stops if s.get("start") and s.get("end")]

    conflicts = []
    unknown_drive = []
    for i in range(len(timed) - 1):
        a, b = timed[i], timed[i + 1]
        if not a.get("address") or not b.get("address"):
            unknown_drive.append((a, b, None))
            continue
        secs = oc.driving_seconds(a["address"], b["address"])
        # Even with unknown drive, overlapping times (end + buffer > next start) is a conflict.
        if secs is None:
            overlap_at = a["end"] + timedelta(minutes=BUFFER_MIN)
            if overlap_at > b["start"]:
                late = int((overlap_at - b["start"]).total_seconds() // 60)
                conflicts.append((a, b, None, late, overlap_at))
            else:
                unknown_drive.append((a, b, None))
            continue
        arrive = a["end"] + timedelta(seconds=secs) + timedelta(minutes=BUFFER_MIN)
        if arrive > b["start"]:
            late = int((arrive - b["start"]).total_seconds() // 60)
            conflicts.append((a, b, secs, late, arrive))

    if not conflicts and not missing and not unknown_drive:
        oc.save_state(f"calendar-conflict-{day.isoformat()}.json", {"hash": hashlib.sha256(b"").hexdigest(), "n": 0})
        return oc.emit(None)
    # If only unknown drives and no conflicts/missing, mention once? Better include in post only with conflicts or missing.
    # Unknown drive between jobs could hide a conflict — mention it.

    lines = [f"*日历冲突 · {label} {oc.format_day(day)}*", ""]
    if conflicts:
        for a, b, secs, late, arrive in conflicts:
            ta = oc.BRAND_TAG.get(a["brand"], a["brand"])
            tb = oc.BRAND_TAG.get(b["brand"], b["brand"])
            lines.append(
                f"• {oc.fmt_hhmm(a['start'])}–{oc.fmt_hhmm(a['end'])} {ta} {a.get('address') or ''}"
            )
            if secs is None:
                lines.append(f"  → 时间已重叠或缓冲不足（车程暂未能估算）+ {BUFFER_MIN} 分钟缓冲")
            else:
                drive_min = int(round(secs / 60))
                lines.append(f"  → 车程约 {drive_min} 分钟 + {BUFFER_MIN} 分钟缓冲")
            lines.append(
                f"  无法赶上 {oc.fmt_hhmm(b['start'])}–{oc.fmt_hhmm(b['end'])} {tb} {b.get('address') or ''}"
            )
            if secs is None:
                lines.append(f"  （仅按结束时间 + 缓冲，晚约 {late} 分钟；车程未计入）")
            else:
                lines.append(f"  （含缓冲预计 {oc.fmt_hhmm(arrive)} 才到，晚约 {late} 分钟）")
            lines.append("")
    else:
        lines.append("按「上一单结束 + 车程 + 15 分钟」计算，未发现冲突。")
        lines.append("")

    if unknown_drive:
        lines.append("以下相邻工单无法估算车程（地址或路线服务失败），未计入冲突：")
        for a, b, _ in unknown_drive:
            lines.append(
                f"• {oc.fmt_hhmm(a.get('start'))} {a.get('address') or '?'} → {oc.fmt_hhmm(b.get('start'))} {b.get('address') or '?'}"
            )
        lines.append("")

    if missing:
        lines.append("缺结束时间（未按默认时长估算，请补充各工单类型默认分钟数后再启用估算）：")
        for s in missing:
            tag = oc.BRAND_TAG.get(s["brand"], s["brand"])
            lines.append(
                f"• {oc.fmt_hhmm(s.get('start'))} {tag} {s.get('address') or ''} （{job_type_hint(s)}）"
            )
        lines.append("")

    msg = "\n".join(lines).strip()
    digest = hashlib.sha256(msg.encode("utf-8")).hexdigest()
    st = oc.load_state(f"calendar-conflict-{day.isoformat()}.json", {})
    if st.get("hash") == digest:
        return oc.emit(None)
    oc.save_state(f"calendar-conflict-{day.isoformat()}.json", {
        "hash": digest,
        "n_conflicts": len(conflicts),
        "n_missing": len(missing),
        "updated": oc.melbourne_now().isoformat(),
    })
    return oc.emit(msg)


if __name__ == "__main__":
    raise SystemExit(main())
