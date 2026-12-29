# Stage 2C+D recovery runbook — void, new session, deterministic runner

**UNAPPROVED — offline ready only.** This PR does not apply `069` or `070` to Neon, does not send mail, and does not reopen revoked legacy gates.

## Why recovery exists

Live Stage 2C+D attempt #1 left production with permanently revoked `emoro`/`emporo` gates, one never-accepted `queued` `TEST_INV_S901` outbox row, a consumed approval, a `claimed` family barrier, and an attempt ledger row. Those historical rows stay. Recovery never `DELETE`s them, never un-revokes the legacy gates, and never retries the aborted send.

## 1. Controlled void of never-accepted queued rows

Library: `src/lib/platform/gmail-production/legacy-queued-void.ts`  
CLI: `scripts/stage2cd-legacy-queued-void.mts` (default OFF). Isolated-local is the default path. `--production-mode` is accepted only when `STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true` and the independent manifest binds the production 5-tuple, raw SHA-256, code SHA, deployment anchor, and DB-clock window. HTTP void requires `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED=true`, owner role, and the same raw manifest hash and window.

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
- recipient remains `zhuyubskl@gmail.com` only

The outbox row is marked `canceled` with `retryable=false`. The barrier is marked `canceled` and kept. An audit row is written to `platform.invoice_gmail_void_audit`. A successful production void consumes a one-shot `platform.invoice_gmail_admission_receipt`. Any `attempt_count > 0`, non-empty provider id, or `sending`/`unknown`/`sent` status fails closed.

## 2. New controlled synthetic session

Migrations: `069` then `070` (additive; `068` untouched)  
Library: `src/lib/platform/gmail-production/session-recovery.ts`  
CLI: `scripts/stage2cd-session-seed.mts`

The seed CLI never self-approves. It requires `--approval-file` and `--expected-approval-sha256` checked against the raw manifest bytes before parsing or connecting. `approvalBytes` are mandatory. The same `run_id` is idempotent only when the stored approval SHA-256 still matches. Seed persists `window_start`, `window_end`, `code_sha`, and `deployment_anchor` on the session row. Gate open and approve enforce that window with `clock_timestamp()`.

Repo apply CLIs and the raw `069_production_apply.sql` wrapper are hard-disabled for production. Live `069`/`070` apply stays HOLD and, if later approved, will use a separate frozen one-shot bundle outside this repo (`apply-069.sh` / `apply-070.sh`) with pinned hashes, a maintenance fence, an encrypted backup no older than 60 minutes plus a PITR anchor, and one transaction. This PR does not apply either migration to Neon.

Session fixtures are run-scoped `TEST_INV_R*` identities derived from the approved `run_id`, recipient `zhuyubskl@gmail.com`. Session gates live in `platform.invoice_gmail_session_gate` so legacy revoked rows stay revoked. Per-session budget remains max 2 synthetic emails. Once a session gate is revoked it cannot be reopened. `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` stays OFF.

Session seed refuses to start while a never-accepted queued synthetic row is still open. Void first.

## 3. If a new session aborts and leaves a queued row

Do not reuse the original session approval. Close-only first so the session is `revoked` or `closed` and both session gates are revoked. Then run `scripts/stage2cd-aborted-session-queued-void.mts` with a **new** independently approved manifest (`kind=stage2cd-aborted-session-queued-void-approval`). The void is allowed only for a never-accepted queued session fixture row. After that void, a later seed may start a new `run_id`. The aborted session stays terminal.

## 4. Deterministic runner

Library: `src/lib/platform/gmail-production/deterministic-runner.ts`  
CLI: `scripts/stage2cd-deterministic-runner.mts`

- Cookie only from `STAGE2CD_OWNER_SESSION_COOKIE`. `--cookie` is rejected. Cookie values are never printed.
- Each brand opens its own gate with a fresh `sessionDeadline` computed immediately before that brand's gate open. The dispatch cutoff `min(approval.expires_at, sessionDeadline) - 90s` is checked per brand.
- UUID fields are strictly validated. Responses missing matching `orgId` / `business` / `jobId` / `invoiceNumber` / outbox identity are rejected.
- Network errors, timeouts, SIGINT, SIGTERM, and unhandled rejection abort the in-flight request, then run backup close-only. The runner verifies HTTP 200, `locked` covering both brands, and no `fatalLockbackFailed`. If close-only fails, it reports loudly and exits non-zero.
- After both brand gates close, the session is finalized to `closed`. Abort lockback marks the session `revoked`. Neither terminal state can be reopened. `session_close` requires owner role.
- During the 10-minute queued wait the runner uses `watchdog?clockOnly=true`. That path reads the DB clock, persisted session window, and bound deployment id, and writes nothing. `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED` is not required for the wait.
- Enabling temporary flags creates a new Vercel deployment ID on the same SHA. Before send, independently confirm that new READY id and bind it with `scripts/stage2cd-bind-deployment.mts`. The previous READY id is rejected. Gate open, approve, and runner fail closed unless the runtime deployment id matches the bound id.
- The approval window reserves 25 minutes for operation and 15 minutes for shutdown. Never auto-resend.
- If `min(approval.expires_at, sessionDeadline) - 90s` is already insufficient, it abort with `backupCloseOnly=true` immediately.
- The only allowed non-200 send response is HTTP 409 `accepted_but_unverified` with `status=unknown`, `deliveryState=accepted_unverified`, and a non-empty `providerMessageId`. The runner then immediately reconciles, confirms `sent_confirmed`, ticks clock-only once, then runs the real watchdog health check. That health check requires `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED=true`. Close-only remains available after window expiry and while the watchdog flag is OFF.
- Any other failure runs `backupCloseOnly=true`, writes a sanitized receipt, and exits non-zero. No retry. No resend.

## Safety windows (unchanged)

- Undo window: 10 minutes (`UNDO_SEND_WINDOW_MS`)
- Approval/session ceiling: 15 minutes
- Remaining-window floor: 90 seconds (`REMAINING_WINDOW_SAFETY_MS`)
- Recipient: `zhuyubskl@gmail.com` only
