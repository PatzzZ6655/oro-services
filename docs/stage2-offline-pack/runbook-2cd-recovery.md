# Stage 2C+D recovery runbook — void, new session, deterministic runner

**UNAPPROVED — offline ready only.** This PR does not apply `069` to Neon, does not send mail, and does not reopen revoked legacy gates.

## Why recovery exists

Live Stage 2C+D attempt #1 left production with permanently revoked `emoro`/`emporo` gates, one never-accepted `queued` `TEST_INV_S901` outbox row, a consumed approval, a `claimed` family barrier, and an attempt ledger row. Those historical rows stay. Recovery never `DELETE`s them, never un-revokes the legacy gates, and never retries the aborted send.

## 1. Controlled void of never-accepted queued rows

Library: `src/lib/platform/gmail-production/legacy-queued-void.ts`  
CLI: `scripts/stage2cd-legacy-queued-void.mts` (default OFF, isolated-local only). `--production-mode` is rejected. HTTP void requires `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED=true` and stays default-OFF. A later production entry is documented only as a DRAFT in `docs/stage2-offline-pack/draft-production-controlled-entry.md`.

Void is allowed only for the pinned aborted S901 outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc` when all of these are true:

- invoice `TEST_INV_S901`, brand `emoro`, org `oro`
- approval `6b4f2690-053a-4535-937f-2d205f154c87`
- `status = 'queued'`
- `attempt_count = 0`
- empty/null `provider_message_id`, `claim_token`, `smtp_message_id`, and delivered RFC message id
- `sent_at IS NULL`
- `claimed_at IS NULL`
- family barrier `claimed` with matching outbox id and `http_post_started_at IS NULL`
- attempt ledger contains only the enqueue row
- both legacy brand gates already `revoked=true` and `send_enabled=false`
- request `invoiceNumber` / `jobId` / `business` match the outbox row and synthetic invoice

The outbox row is marked `canceled` with `retryable=false`. The barrier is marked `canceled` and kept. An audit row is written to `platform.invoice_gmail_void_audit`. Any `attempt_count > 0`, non-empty provider id, or `sending`/`unknown`/`sent` status fails closed. Migration `069` also installs triggers so voided outbox rows and closed/revoked session rows stay immutable.

## 2. New controlled synthetic session

Migration: `db/migrations/069_phase9b2_stage2cd_session_recovery.sql` (additive; `068` untouched)  
Library: `src/lib/platform/gmail-production/session-recovery.ts`  
CLI: `scripts/stage2cd-session-seed.mts`

The seed CLI never self-approves. It requires `--approval-file` and `--expected-approval-sha256` checked against the raw manifest bytes before parsing or connecting. `--production-mode` is rejected. Migration `069` must be applied through the existing ledger-checked migration path before any production use. This PR does not apply `069` to Neon. Production safe-entry accepts the pre-069 7-row ledger or the post-069 8-row ledger so merging cannot fail-close the existing path before `069` is applied. Merging auto-deploys `main` with that dual-ledger check. `069` and its ledger row must be applied later in one transaction under a separately approved window. After `069` is applied, rolling back to pre-PR code would fail the old exact-7 ledger check, so the only rollback is forward-fix / close-only. Lock order is advisory lock → session row → gates in fixed business order → outbox/barrier. See `draft-production-controlled-entry.md`.

Session fixtures are run-scoped `TEST_INV_R*` identities derived from the approved `run_id`, recipient `zhuyubskl@gmail.com`. Session gates live in `platform.invoice_gmail_session_gate` so legacy revoked rows stay revoked. Per-session budget remains max 2 synthetic emails. Once a session gate is revoked it cannot be reopened. `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` stays OFF.

Session seed refuses to start while a never-accepted queued synthetic row is still open. Void first.

## 3. Deterministic runner

Library: `src/lib/platform/gmail-production/deterministic-runner.ts`  
CLI: `scripts/stage2cd-deterministic-runner.mts`

- Cookie only from `STAGE2CD_OWNER_SESSION_COOKIE`. `--cookie` is rejected. Cookie values are never printed.
- Each brand opens its own gate with a fresh `sessionDeadline` computed immediately before that brand's gate open. The dispatch cutoff `min(approval.expires_at, sessionDeadline) - 90s` is checked per brand.
- UUID fields are strictly validated. Responses missing matching `orgId` / `business` / `jobId` / `invoiceNumber` / outbox identity are rejected.
- Network errors, timeouts, SIGINT, SIGTERM, and unhandled rejection run backup close-only. The runner verifies HTTP 200, `locked` covering both brands, and no `fatalLockbackFailed`. If close-only fails, it reports loudly and exits non-zero.
- After both brand gates close, the session is finalized to `closed`. Abort lockback marks the session `revoked`. Neither terminal state can be reopened.
- `approvalId`, `outboxId`, `scheduledSendAt`, `sessionDeadline`, and `providerMessageId` are taken from JSON responses.
- During the 10-minute queued wait the runner may only tick the queued watchdog.
- If `min(approval.expires_at, sessionDeadline) - 90s` is already insufficient, it abort with `backupCloseOnly=true` immediately.
- The only allowed non-200 send response is HTTP 409 `accepted_but_unverified` with `status=unknown`, `deliveryState=accepted_unverified`, and a non-empty `providerMessageId`. The runner then immediately reconciles, confirms `sent_confirmed`, ticks watchdog once, and closes the brand gate.
- Any other failure runs `backupCloseOnly=true`, writes a sanitized receipt, and exits non-zero. No retry. No resend.

## Safety windows (unchanged)

- Undo window: 10 minutes (`UNDO_SEND_WINDOW_MS`)
- Approval/session ceiling: 15 minutes
- Remaining-window floor: 90 seconds (`REMAINING_WINDOW_SAFETY_MS`)
