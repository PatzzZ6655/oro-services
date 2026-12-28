# Stage 2C+D recovery runbook — void, new session, deterministic runner

**UNAPPROVED — offline ready only.** This PR does not apply `069` to Neon, does not send mail, and does not reopen revoked legacy gates.

## Why recovery exists

Live Stage 2C+D attempt #1 left production with permanently revoked `emoro`/`emporo` gates, one never-accepted `queued` `TEST_INV_S901` outbox row, a consumed approval, a `claimed` family barrier, and an attempt ledger row. Those historical rows stay. Recovery never `DELETE`s them, never un-revokes the legacy gates, and never retries the aborted send.

## 1. Controlled void of never-accepted queued rows

Library: `src/lib/platform/gmail-production/legacy-queued-void.ts`  
CLI: `scripts/stage2cd-legacy-queued-void.mts` (default OFF, isolated-local)

Void is allowed only when all of these are true:

- synthetic pinned invoice
- `status = 'queued'`
- `attempt_count = 0`
- empty/null `provider_message_id`
- `sent_at IS NULL`
- `claimed_at IS NULL`
- family barrier `claimed` with `http_post_started_at IS NULL`

The outbox row is marked `canceled` with `retryable=false`. The barrier is marked `canceled` and kept. An audit row is written to `platform.invoice_gmail_void_audit`. Any `attempt_count > 0`, non-empty provider id, or `sending`/`unknown`/`sent` status fails closed.

## 2. New controlled synthetic session

Migration: `db/migrations/069_phase9b2_stage2cd_session_recovery.sql` (additive; `068` untouched)  
Library: `src/lib/platform/gmail-production/session-recovery.ts`  
CLI: `scripts/stage2cd-session-seed.mts`

New pins: `TEST_INV_S921` (emoro) and `TEST_INV_S922` (emporo), recipient `zhuyubskl@gmail.com`. Session gates live in `platform.invoice_gmail_session_gate` so legacy revoked rows stay revoked. Per-session budget remains max 2 synthetic emails. Once a session gate is revoked it cannot be reopened. `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` stays OFF.

Session seed refuses to start while a never-accepted queued synthetic row is still open. Void first.

## 3. Deterministic runner

Library: `src/lib/platform/gmail-production/deterministic-runner.ts`  
CLI: `scripts/stage2cd-deterministic-runner.mts`

- Cookie only from `STAGE2CD_OWNER_SESSION_COOKIE`. `--cookie` is rejected. Cookie values are never printed.
- `approvalId`, `outboxId`, `scheduledSendAt`, `sessionDeadline`, and `providerMessageId` are taken from JSON responses.
- During the 10-minute queued wait the runner may only tick the queued watchdog.
- If `min(approval.expires_at, sessionDeadline) - 90s` is already insufficient, it abort with `backupCloseOnly=true` immediately.
- The only allowed non-200 send response is HTTP 409 `accepted_but_unverified` with `status=unknown`, `deliveryState=accepted_unverified`, and a non-empty `providerMessageId`. The runner then immediately reconciles, confirms `sent_confirmed`, ticks watchdog once, and closes the brand gate.
- Any other failure runs `backupCloseOnly=true`, writes a sanitized receipt, and exits non-zero. No retry. No resend.

## Safety windows (unchanged)

- Undo window: 10 minutes (`UNDO_SEND_WINDOW_MS`)
- Approval/session ceiling: 15 minutes
- Remaining-window floor: 90 seconds (`REMAINING_WINDOW_SAFETY_MS`)
