#!/usr/bin/env python3
"""Hourly 待联系租客 list 07:00–18:00 Melbourne. Prints message or NO_REPLY.

Lists all Contacting* jobs from both Jobs DBs, grouped by status.
Stay silent when the list is empty, or unchanged since the last post
(including across days).
"""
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
        items = oc.contacting_tenant_jobs()
        payloads = oc.build_contact_tenants_payloads(day, items)
        msg = oc.format_contact_tenants_message(day, items)
    except Exception as e:
        oc.job_log("contact_tenants", oc.redact_secrets(str(e)))
        print(oc.NO_REPLY)
        return 1

    if os.environ.get("PRINT_BLOCKS"):
        print(json.dumps(payloads, ensure_ascii=False, indent=1), file=sys.stderr)
    # Hash without the clock text so only real list changes trigger a post.
    digest_src = json.dumps(payloads, ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(digest_src.encode("utf-8")).hexdigest()
    state = oc.load_state("contact-tenants.json", {})

    if not payloads:
        oc.save_state("contact-tenants.json", {
            "day": day.isoformat(),
            "hash": hashlib.sha256(b"").hexdigest(),
            "had_items": False,
            "n": 0,
            "updated": oc.melbourne_now().isoformat(),
        })
        return oc.emit(None)

    # Stay silent when the list is unchanged since the last post, including across days.
    if state.get("hash") == digest:
        return oc.emit(None)

    oc.save_state("contact-tenants.json", {
        "day": day.isoformat(),
        "hash": digest,
        "had_items": True,
        "n": len(items),
        "chunks": len(payloads),
        "updated": oc.melbourne_now().isoformat(),
    })

    # Same list, now with the "updated HH:MM" line for the posted copy.
    payloads = oc.build_contact_tenants_payloads(day, items, updated=oc.melbourne_now().strftime("%H:%M"))
    channel = oc.slack_announce_channel(
        "CONTACT_TENANTS_CHANNEL", "SLACK_CHANNEL",
        default=oc.SLACK_CHANNEL_CONTACT_TENANTS,
    )
    if oc.DRY_RUN or not channel:
        for i, pl in enumerate(payloads, 1):
            oc.job_log("contact_tenants", f"chunk {i}/{len(payloads)} blocks={len(pl.get('blocks') or [])} text={pl.get('text') or ''}")
        if oc.DRY_RUN:
            return oc.emit(None)
        if not channel:
            oc.job_log("contact_tenants", "no channel; not posting")
            return oc.emit(None)

    try:
        for pl in payloads:
            oc.slack_post_blocks(channel, pl["text"], pl["blocks"])
    except Exception as e:
        oc.job_log("contact_tenants", "post error: " + oc.redact_secrets(str(e)))
        return oc.emit(msg)
    return oc.emit(None)


if __name__ == "__main__":
    raise SystemExit(main())
