#!/usr/bin/env python3
"""Daily 在跑工单 digest at 07:30 Melbourne. Prints message or 暂无在跑工单."""
from __future__ import annotations

import hashlib
import json
import os
import sys
from datetime import date

import oro_common as oc


def day_from_env() -> date:
    raw = os.environ.get("ROUTE_DATE") or os.environ.get("JOB_DATE")
    if raw:
        return date.fromisoformat(raw)
    return oc.melbourne_now().date()


def main() -> int:
    day = day_from_env()
    try:
        groups, leftover = oc.active_jobs_by_group()
        if leftover and oc.job_verbose():
            from collections import Counter
            counts = Counter((it.get("status") or "(none)") for it in leftover)
            oc.job_log("active_jobs", "skip unmatched: " + ", ".join(f"{k}×{n}" for k, n in counts.most_common()))
        payloads = oc.build_active_jobs_payloads(day, groups)
        # Text fallback kept for hashing / dry-run logs; Block Kit is the posted body.
        msg = oc.format_active_jobs_message(day, groups)
    except Exception as e:
        oc.job_log("active_jobs", oc.redact_secrets(str(e)))
        print(oc.NO_REPLY)
        return 1

    if os.environ.get("PRINT_BLOCKS"):
        print(json.dumps(payloads, ensure_ascii=False, indent=1), file=sys.stderr)
    digest_src = json.dumps(payloads, ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(digest_src.encode("utf-8")).hexdigest()
    state = oc.load_state("active-jobs.json", {})
    if state.get("day") == day.isoformat() and state.get("hash") == digest:
        return oc.emit(None)

    oc.save_state("active-jobs.json", {
        "day": day.isoformat(),
        "hash": digest,
        "n": sum(len(items) for _, items in groups),
        "chunks": len(payloads),
        "updated": oc.melbourne_now().isoformat(),
    })

    # Block Kit cannot go through OpenClaw text announce. Post via chat.postMessage,
    # then NO_REPLY so the cron does not also announce the JSON / fallback text.
    channel = oc.slack_announce_channel(
        "ACTIVE_JOBS_CHANNEL", "SLACK_CHANNEL",
        default=oc.SLACK_CHANNEL_ACTIVE_JOBS,
    )
    if oc.DRY_RUN or not channel:
        for i, pl in enumerate(payloads, 1):
            atts = pl.get("attachments") or []
            blocks = pl.get("blocks") or []
            if atts and not blocks:
                blocks = (atts[0].get("blocks") or []) if isinstance(atts[0], dict) else []
            color = ""
            if atts and isinstance(atts[0], dict):
                color = atts[0].get("color") or ""
            raw = oc.json.dumps(atts or blocks, ensure_ascii=False)
            oc.job_log(
                "active_jobs",
                f"chunk {i}/{len(payloads)} blocks={len(blocks)} chars={len(raw)} color={color} text={pl.get('text') or ''}",
            )
        if oc.DRY_RUN:
            return oc.emit(None)
        if not channel:
            oc.job_log("active_jobs", "no channel; not posting")
            return oc.emit(None)

    try:
        import time
        for i, pl in enumerate(payloads):
            if i:
                # Several status messages in a row; stay under Slack's post rate.
                time.sleep(0.4)
            oc.slack_post_blocks(
                channel,
                pl["text"],
                pl.get("blocks") or None,
                pl.get("attachments") or None,
            )
    except Exception as e:
        oc.job_log("active_jobs", "post error: " + oc.redact_secrets(str(e)))
        # Last resort: text-only announce of the compact mrkdwn, so a layout
        # API failure does not silently drop the morning digest.
        return oc.emit(msg)
    return oc.emit(None)


if __name__ == "__main__":
    raise SystemExit(main())
