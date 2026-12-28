# Stage 2D runbook — auto lock-back and emergency kill-switch

**UNAPPROVED — offline ready only.**

## Inputs checklist

- [ ] Owner session
- [ ] Explicit `org_id=oro`
- [ ] Explicit `business=emoro|emporo`
- [ ] `enabled: false` / `sendEnabled: false`
- [ ] No requirement for `jobId`, invoice number, or `SEND_ENABLED=true`

## Online auto-lockback watchdog (implemented offline, cron HOLD / UNAPPROVED)

Library: `src/lib/platform/gmail-production/watchdog.ts`  
Default-OFF route: `GET` and `POST /internal/api/platform/invoice-gmail/watchdog`  
Flag: `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED` (only the exact string `true` enables it)  
CLI: `scripts/stage2cd-online-watchdog.mts` (default OFF; DB URL only from `STAGE2_WATCHDOG_DATABASE_URL`; this PR keeps `--run` isolated-local only)  
Local Stage 2A CLI remains `scripts/stage2-gate-watchdog.mts`

The watchdog:

- Uses real-time `clock_timestamp()` inside a transaction with `FOR UPDATE` row locks.
- Scans `platform.invoice_gmail_send_gate` for any open gate (`send_enabled = true`) whose `session_deadline` has passed, is missing/malformed, is inside the 90 second remaining-window floor, exceeds the 15 minute authorized ceiling, or is inconsistently `revoked = true` while still open.
- Distinguishes a healthy in-flight send from a freeze. An active `status='sending'` attempt with a valid unexpired lease (`claim_token` present, `claimed_at` present, `claimed_at` not more than 5 seconds ahead of `clock_timestamp()`, and `claimed_at + 90s > clock_timestamp()`) does **not** trigger lockback. Schema `068` has no dedicated `lease_expires_at`; the authoritative lease is the outbox `claimed_at` / `claim_token` pair. Database checks use PostgreSQL `clock_timestamp()` as `now`.
- A stranded `status='sending'` attempt (expired lease, missing lease timestamp or token, lease past deadline, or `claimed_at` in the future beyond the 5 second skew bound, reason `future_claimed_at_skew`), an `unknown` attempt, or a fatal barrier state (`unknown`, `stranded`, `post_send_db_failed`, `accepted_unverified`) immediately closes both brands in one transaction without waiting for the gate deadline.
- Returns `alertRequired`, `backupCloseOnlyRequired`, `fatalLockbackFailed`, and structured `alert` metadata so a responder can act on lockback failures or unknown/stranded freezes.
- Unconditionally locks back (`send_enabled = false`, `revoked = true`) even with zero incoming send requests, preserving existing `updated_by` audit metadata.
- Never reopens a gate, never replays `unknown` sends, never touches real invoices.
- Is idempotent across concurrent watchdog ticks on independent connections and stale serverless instances.
- Fatal or unknown live send outcomes immediately close both brands. Close-only permission can never reopen.

`GET` is reserved for a later approved Vercel Cron `Authorization: Bearer $CRON_SECRET` tick and rejects a missing or wrong bearer with 0 writes. `POST` is the owner/internal trigger and likewise rejects a wrong bearer. Regular watchdog ticks stay default-OFF: when `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED` is not the exact string `true`, `GET`/`POST` without backup close-only return `403` with 0 DB writes.

Emergency backup close-only (`backupCloseOnly=true` / `backup_close_only=true`) is **independent** of `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`. It remains runnable while that flag is OFF, provided the caller passes exact `Authorization: Bearer $CRON_SECRET` or an authenticated owner session. Missing or wrong auth returns `401` with 0 DB writes. This path can only revoke/disable both `emoro` and `emporo` atomically and can never open or enable sending.

**Do not add this route to `vercel.json` cron or OpenClaw cron in this PR.** Cron activation stays **HOLD / UNAPPROVED** until Pat separately approves Stage 2C+D.

## Proposed schedule (HOLD / UNAPPROVED — not activated)

- Cadence: every 1 minute during an approved Stage 2C window only.
- Timeout: 30 seconds (`maxDuration = 30`).
- Missed tick: the next successful tick still locks any open expired/malformed/revoked-open gate, and any stranded/unknown/fatal send. No send replay.
- Failure alert: a non-200 watchdog response, `alertRequired=true`, `backupCloseOnlyRequired=true`, or `fatalLockbackFailed=true` is an incident. Confirm the alert channel is reachable before any live window. Do not retry sends. Run owner close-only for both brands.
- Backup close-only protocol: owner `mode: "gate"` with explicit `org_id` + `business` + `enabled: false` for `emoro` and `emporo`. Independent missed-tick backup: `POST`/`handler` with `backupCloseOnly=true`, or `scripts/stage2cd-online-watchdog.mts --run --isolated-local --backup-close-only`. Both lock `emoro` and `emporo` atomically. This path cannot enable sending, and it does not depend on `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`.
- Live execution prerequisites remain HOLD: clean checkout of the exact approved merged SHA, independent Pat-approved manifest hash, verified Neon direct host with `verify-full` TLS, migration content checksum integrity, independent pre-execution backup, and a maintenance window.

## Steps (future, not this PR) — HOLD / UNAPPROVED

1. Call close-only `mode: "gate"`.
2. Confirm `send_enabled=false` and `revoked=true` for that `(org_id, business)` only.
3. Confirm expiry uses `clock_timestamp()` after row locks and lock-back needs no human click.
4. Confirm enable is impossible on the decoupled close-only path.
5. If zero requests arrive after the session deadline, the isolated watchdog can lock the gate. Live independent shutdown stays default-OFF.
6. Gate enable requires an explicit absolute `sessionDeadline`. Duplicate open, extend, or reopen after revoke is rejected.
7. Live cron / production watchdog activation needs separate formal approval.

## Evidence template

- Gate row before/after
- DB `clock_timestamp()` vs approval `expires_at` / `session_deadline`
- Outbox/barrier state if a send was in flight (`unknown` stays frozen)
- Approval: **UNAPPROVED — offline ready only**
