# Phase 9B-2 Stage 1 — Production Gmail Integration

This pull request adds a default-OFF production Gmail path. It does not send real email, does not apply migrations to Neon, and does not add cron jobs.

## Does 067 suffice?

**No. A separate `068` schema proposal is required before Stage 2.**

`067` provides `logical_send_key`, the A9B attempt ledger, and revision auth. It does not provide:

- a transport-invariant family barrier shared by the legacy SMTP invoice route and the new Gmail path
- one-time approval bound to envelope, body hash, expiry, and revocation
- private durable cross-instance attachment bytes
- a DB-backed live send-enable / kill switch

Proposal files (local isolated PostgreSQL only):

- `db/migrations/068_phase9b2_stage1_production_gmail.sql`
- `db/rollbacks/068_phase9b2_stage1_production_gmail.sql`

Do not apply `068` to Neon from this pull request.

## Feature gates (all default OFF)

| Variable | Default | Purpose |
| --- | --- | --- |
| `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` | unset / not `true` | Production Gmail `messages.send` |
| `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` | unset / not `true` | Read-only unknown recovery |
| `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED` | unset / not `true` | Persistent one-time approval |
| `INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED` | unset / not `true` | Shared SMTP/Gmail family claim. Also turns on when production send is `true`. |
| `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` | unset / not `true` | Customer/PM recipient sending. First probe stays synthetic-only. |
| `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED` | unset / not `true` | Supervised first probe to Pat's private test inbox. |
| `INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED` | unset / not `true` | Independent Stage 2 read-only profile/metadata probe. |
| `INVOICE_A8_OUTBOX_ENABLED` | existing | Unchanged A8 mock outbox |
| `INVOICE_A9B_CONTROLLED_SEND_ENABLED` | existing | Unchanged A9B synthetic send |
| `INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_ENABLED` | existing | Unchanged A9B synthetic reconcile |

Production OAuth is distinct from Drive/staff Google credentials and from isolated test project `865378277531`:

- `INVOICE_GMAIL_PRODUCTION_CLIENT_ID`
- `INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET`
- `INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX`
- `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE`

Missing flags or credentials fail closed. Tokens are never logged.

## Schema cache refresh

`detectA9B2SchemaReady` and `detectStage1SchemaReady` cache per query/pool.

After applying `067` or `068` on a live process:

1. Call `clearA9B2SchemaReadyCache(query)` and `clearStage1SchemaReadyCache(query)`, or
2. Recycle the serverless instance so the WeakMap cache is empty.

A cached `false` from before the migration would otherwise keep the new path fail-closed until refresh.

`detectStage1SchemaStatus` distinguishes confirmed pre-`068` absence (`to_regclass` null or PostgreSQL `42P01`) from query errors and partial schema. Transient DB errors are never cached as "068 not deployed". Legacy SMTP may skip the barrier only when `068` is confirmed absent and production Gmail send is not active. Query errors, partial `068`, or a switched-on production send fail closed and never return `skipped`.

## Instant kill switch and rollback

1. Set `platform.invoice_gmail_send_gate.send_enabled = false` or `revoked = true` for the brand. Dispatch completes MIME assembly, PDF SHA-256 verification, OAuth refresh, and `getProfile` first, then re-reads the live DB gate, approval revocation, approval expiry, and outbox cancel state as the last step immediately before the `messages.send` HTTP POST. This stops sends up to the instant before HTTP POST and cannot abort an already-in-flight network packet. No redeploy is required.
2. Set `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` to anything other than `true` and redeploy/recycle. Env flags alone are not the instant switch.
3. Leave `INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED=true` until in-flight SMTP/Gmail claims are verified, so a rollback cannot reopen a double-send window.
4. Unknown, `accepted_unverified`, stranded, and `post_send_db_failed` rows stay blocked. Recovery is read-only unique-match on `X-ORO-Outbox-Ref`. Never auto-resend.

## Cutover safety for in-flight legacy SMTP

Enable the family barrier **before** production Gmail send. During enablement:

- Drain or pause invoice send first. No old deployment instance may still be in-flight on SMTP during the switch. A legacy send that already passed `existing.sent` on old instances can still complete on the old code path.
- After the barrier is on, both SMTP and Gmail claim `platform.invoice_send_family_barrier` keyed by org/brand/invoice, never by transport.
- If SMTP accepted the message but `markInvoiceSent` failed, the barrier stays `post_send_db_failed` and the other path cannot send.

When `068` is confirmed absent and production Gmail send is not active, the legacy invoice route keeps its previous behaviour, including swallowing `markInvoiceSent` errors. After `068` exists, legacy SMTP always claims the shared family barrier even if `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` is turned OFF, so a rollback cannot re-send an invoice already sent or unknown via Gmail. The legacy route resolves the full `supersedes_id` root chain and passes that `rootInvoiceId` into the shared family key. SMTP exceptions or lost responses retain an uncertain barrier and are never released as a clean failure.

## Send-As identities

- Emoro Building `<info.emoro@orosvc.com>`
- Emporo Plumbing `<info.emporo@orosvc.com>`

Brand mixing is rejected.

## Stage 1 authoritative PDF publication boundary

Stage 1 authoritative PDF publication is scoped to the isolated Stage 1 synthetic/trusted fixture boundary. `publishAuthoritativeInvoicePdfs` writes the tax invoice PDF, companion PDF, published SHA-256 hashes, and `liveVersion` in one PostgreSQL transaction. `loadAuthoritativeInvoiceSource` re-reads lifecycle version, published hashes, and attachment bytes in one transaction.

This pull request does **not** wire the real production invoice export path to that publisher. Direct fixture writes prove the isolated Stage 1 boundary only. They do not prove end-to-end customer invoice-entry wiring. Real production invoice export wiring remains a separate follow-up. Production customer Gmail sending stays strictly OFF.

## Clean pre-POST failure and unknown outcomes

Proven pre-POST failures (PDF verification, MIME assembly, token/profile prepare, or mock prepare) mark the outbox `failed` and release the `in_flight` family barrier in one transaction, but only while `http_post_started_at` is still null. The failed outbox row and consumed approval stay immutable. A fresh explicit manual approval uses a new approval-scoped logical send key, so the failed audit row does not deadlock re-entry. `sent`, `in_flight`, and `unknown` rows still block both Gmail and legacy SMTP.

Unknown HTTP or DB outcomes keep both barriers locked across restarts. Recovery is manual reconciliation only. `beforePost` verifies `org_id`, `business`, `outbox_id`, and claim/barrier binding and stamps `http_post_started_at` in the same transaction.

## Stage 2 read-only probe verification

Stage 2 readiness verifies all three already-passed fixed probes. It never re-sends email. `overallOk` is true only when every probe matches its exact Gmail ID, `X-ORO-Outbox-Ref`, From alias, `To: zhuyubskl@gmail.com`, non-empty ORO probe Subject convention, `SENT` label, and a unique RFC 5322 `Message-ID`. A single client-chosen historical ID cannot produce `overallOk: true`.
