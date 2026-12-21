#!/usr/bin/env python3
"""#in-progress today-route (cron hourly 07:00-18:00 Melbourne).

One Block Kit message per day: the first run of the day with visits posts it
(chat.postMessage) and stores its ts in state/today-route.json; later runs edit
that same message in place (chat.update). If the message was deleted, a new one
is posted. Always prints NO_REPLY so OpenClaw announce never double-posts.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from datetime import date

import oro_common as oc

STATE_FILE = "today-route.json"
GONE_ERRORS = ("message_not_found", "cant_update_message", "edit_window_closed")


def day_from_env() -> date:
    raw = os.environ.get("ROUTE_DATE") or os.environ.get("JOB_DATE")
    if raw:
        return date.fromisoformat(raw)
    return oc.melbourne_now().date()


def digest_of(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def decide(state: dict, day: date, digest: str, has_stops: bool) -> str:
    """'post' | 'update' | 'none' from the saved state."""
    posted_today = state.get("posted_day") == day.isoformat() and bool(state.get("ts"))
    if not has_stops:
        return "update" if posted_today and state.get("had_stops") else "none"
    if posted_today:
        return "none" if state.get("hash") == digest else "update"
    return "post"


def main() -> int:
    day = day_from_env()
    try:
        stops = oc.build_stops(day)
    except Exception as e:
        print(f"today_route error: {oc.redact_secrets(str(e))}", file=sys.stderr)
        # Don't Slack-post internal errors
        print(oc.NO_REPLY)
        return 1

    state = oc.load_state(STATE_FILE, {})
    digest = digest_of(oc.build_route_payload(day, stops))  # no clock text: only real changes count
    action = decide(state, day, digest, bool(stops))
    if action == "none":
        return oc.emit(None)

    payload = oc.build_route_payload(day, stops, updated=oc.melbourne_now().strftime("%H:%M"))
    channel = oc.slack_announce_channel("TODAY_ROUTE_CHANNEL", default=oc.SLACK_CHANNEL_IN_PROGRESS)

    if oc.DRY_RUN or not channel:
        label = {"post": "would POST a new message", "update": "would UPDATE message ts=" + str(state.get("ts"))}[action]
        print(f"today_route: {label} ({len(stops)} visits, {len(payload['blocks'])} blocks)", file=sys.stderr)
        if os.environ.get("PRINT_BLOCKS"):
            print(json.dumps(payload, ensure_ascii=False, indent=1), file=sys.stderr)
        if oc.DRY_RUN:
            return oc.emit(None)
        oc.job_log("today_route", "no channel; not posting")
        return oc.emit(None)

    posted_today = state.get("posted_day") == day.isoformat() and bool(state.get("ts"))
    ts = state.get("ts") if action == "update" else ""
    use_channel = (state.get("channel") or channel) if action == "update" else channel
    try:
        if action == "update":
            try:
                oc.slack_update_blocks(use_channel, ts, payload["text"], payload["blocks"])
            except Exception as e:
                if not any(k in str(e) for k in GONE_ERRORS):
                    raise
                oc.job_log("today_route", "message gone, posting a new one: " + oc.redact_secrets(str(e)))
                ts = oc.slack_post_blocks(channel, payload["text"], payload["blocks"])
                use_channel = channel
        else:
            ts = oc.slack_post_blocks(channel, payload["text"], payload["blocks"])
    except Exception as e:
        oc.job_log("today_route", "slack error: " + oc.redact_secrets(str(e)))
        if not posted_today and stops:
            # Last resort, first post of the day only: plain-text announce.
            return oc.emit(oc.format_route_message(day, stops))
        return oc.emit(None)

    oc.save_state(STATE_FILE, {
        "day": day.isoformat(),
        "posted_day": day.isoformat(),
        "ts": ts,
        "channel": use_channel,
        "hash": digest,
        "had_stops": bool(stops),
        "n": len(stops),
        "updated": oc.melbourne_now().isoformat(),
    })
    return oc.emit(None)


if __name__ == "__main__":
    raise SystemExit(main())
