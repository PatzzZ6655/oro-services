#!/usr/bin/env python3
"""#new-work-order: post each job once when it is in status New Work Order.

Runs every 15 min 07:00-18:45 Melbourne (OpenClaw cron new-work-order).
Uses the shared job card from oro_common plus a 「完善 / 修改」 link to the
phone job page. TEST jobs (title or address starting "TEST ") are skipped.
Posted job ids are kept in ~/.openclaw/state/new-work-order.json.
Always prints NO_REPLY so OpenClaw announce never posts anything itself.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.parse

import oro_common as oc

STATE_FILE = "new-work-order.json"
CHANNEL_ID = "C0CRZ5594TX"  # #new-work-order (private), Emoro Building workspace
STATUS = "New Work Order"


def is_test(job: dict) -> bool:
    title = (job.get("title") or "").lstrip()
    addr = (job.get("address") or "").lstrip()
    return title.upper().startswith("TEST ") or addr.upper().startswith("TEST ") or oc.is_test_job(job)


def business_of(job: dict) -> str:
    return "emporo" if (job.get("brand") or "").strip().lower() == "emporo" else "emoro"


def job_page_url(job: dict) -> str:
    jid = (job.get("id") or "").strip()
    return f"https://www.orosvc.com/jobs/job/{urllib.parse.quote(jid)}?business={business_of(job)}"


def to_item(job: dict) -> dict:
    return {
        "brand": job.get("brand") or "Emoro",
        "migrationHold": bool(job.get("migrationHold")),
        "address": job.get("address") or "",
        "tenants": oc.tenants_for_job(job),
        "vacant": bool(job.get("vacant")),
        "pm_name": job.get("pm_name") or "",
        "pm_phone": job.get("pm_phone") or "",
        "agency": job.get("agency") or "",
        "work": job.get("work") or job.get("description"),
        "description": job.get("description") or job.get("work") or "",
        "status": (job.get("status") or "").strip(),
    }


def build_payload(job: dict) -> dict:
    item = to_item(job)
    dot = oc.brand_dot(item["brand"])
    company = oc.BRAND_SECTION.get(item["brand"], item["brand"])
    blocks = [
        oc._header_block("🆕 New Work Order"),
        oc._context_block(oc.slack_mrkdwn_escape(company)),
        oc._section_block(oc.format_job_section_mrkdwn(item)),
        *([] if job.get("migrationHold") else [oc._section_block(f"<{job_page_url(job)}|完善 / 修改>")]),
    ]
    addr = oc.short_address(item["address"]) or item["address"] or job.get("title") or ""
    return {"text": f"New Work Order · {company} · {addr}".strip(" ·"), "blocks": blocks}


def nwo_jobs(jobs: list[dict] | None = None) -> list[dict]:
    jobs = jobs if jobs is not None else list(oc.iter_cutoff_jobs())
    return [j for j in jobs if (j.get("status") or "").strip() == STATUS and j.get("id")]


def main() -> int:
    seed_only = "--seed" in sys.argv
    try:
        current = nwo_jobs()
    except Exception as e:
        oc.job_log("new_work_order", oc.redact_secrets(str(e)))
        print(oc.NO_REPLY)
        return 1

    state = oc.load_state(STATE_FILE, None)
    if not isinstance(state, dict) or not state.get("seeded"):
        eligible = [j for j in current if not j.get("migrationHold")]
        ids = sorted({j["id"] for j in eligible})
        real = [j for j in eligible if not is_test(j)]
        summary = {"seeded": True, "posted": ids, "seeded_total": len(ids),
                   "seeded_real": len(real), "seeded_test": len(eligible) - len(real),
                   "seeded_at": oc.melbourne_now().isoformat()}
        print(f"new_work_order: seed state with {len(ids)} current New Work Order jobs "
              f"({len(real)} real, {len(eligible) - len(real)} TEST); nothing posted", file=sys.stderr)
        if not oc.DRY_RUN:
            oc.save_state(STATE_FILE, summary)
        return oc.emit(None)
    if seed_only:
        print("new_work_order: state already seeded", file=sys.stderr)
        return oc.emit(None)

    posted = set(state.get("posted") or [])
    posted_keys = {oc._id_key(x) for x in posted}
    def already_posted(job):
        return bool(posted_keys.intersection(oc._id_key(x) for x in [job["id"], *job.get("authorityAliases", [])]))
    # Held jobs are visible in active-jobs review cards, never consume their
    # new-job notification identity or issue a premature contact action.
    held = [j for j in current if j.get("migrationHold") and not is_test(j)]
    if held:
        oc.job_log("new_work_order", f"migration review required for {len(held)} held job(s); retained for next cycle")
    todo = [j for j in current if not j.get("migrationHold") and not already_posted(j) and not is_test(j)]
    if not todo:
        return oc.emit(None)

    channel = oc.slack_announce_channel("NEW_WORK_ORDER_CHANNEL", default=CHANNEL_ID)
    for job in todo:
        payload = build_payload(job)
        if oc.DRY_RUN:
            print(f"new_work_order: would post job {job['id']} ({business_of(job)}) to {channel}", file=sys.stderr)
            if os.environ.get("PRINT_BLOCKS"):
                print(json.dumps(payload, ensure_ascii=False, indent=1), file=sys.stderr)
            continue
        try:
            oc.slack_post_blocks(channel, payload["text"], payload["blocks"])
        except Exception as e:
            oc.job_log("new_work_order", "post error: " + oc.redact_secrets(str(e)))
            break  # retry on the next run; not marked as posted
        posted.add(job["id"])
        state["posted"] = sorted(posted)
        state["updated"] = oc.melbourne_now().isoformat()
        oc.save_state(STATE_FILE, state)
    return oc.emit(None)


if __name__ == "__main__":
    raise SystemExit(main())
