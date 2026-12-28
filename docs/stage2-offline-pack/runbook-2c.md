# Stage 2C runbook — dual-brand dual-PDF controlled self-send

**UNAPPROVED — offline ready only.** Do not seed live Neon or send mail until Pat gives a later explicit approval.

## 2A offline acceptance vs future live preparation

Stage 2A acceptance is offline only: isolated PostgreSQL, mock transport, default-OFF flags, and this runbook. Future live preparation is a separate HOLD / UNAPPROVED step. It is not wired to production in this PR.

## Production safe-entry (implemented offline, live execution HOLD / UNAPPROVED)

The Production Safe-Entry Seeder is implemented as a CLI-only library. It has no HTTP write route. Live Neon execution remains **HOLD / UNAPPROVED**.

CLI: `scripts/stage2c-production-safe-entry-seed.mts`  
Library: `src/lib/platform/gmail-production/production-safe-entry.ts`

The local-only seeder `scripts/seed-stage2c-synthetic-fixtures.mts` keeps its `--isolated-local` guard unchanged.

Hard constraints enforced before any write:

1. Separately approved target database identity. Requires `--approval-file` and `--approval-sha256`. The signed SHA-256 must match the exact approval bytes. `window_start` / `window_end` must contain the database `clock_timestamp()`. Neon project / branch / endpoint / database / role are read from live DB metadata and must match the approval exactly. Identity is never inferred from a URL substring. `br-dry-field-a79cq56f` and any unapproved database are rejected.
2. Exact fixture hashes for all 4 deterministic watermarked PDFs (`TEST_INV_S901` Emoro tax + companion, `TEST_INV_S902` Emporo tax + companion) must be declared in the approval manifest and verified before writing a single byte.
3. Atomic seed transaction (`BEGIN` … `COMMIT`/`ROLLBACK`) with `pg_advisory_xact_lock`. Idempotent re-entry only when every pinned field matches: `org_id`, `business`, `job_id`, `notion_id`, `invoice_number`, `is_test`, `inactive`, `Cancelled`, revision, attachment SHA-256s. Any partial, conflicting, or real record is rejected.
4. Read-only preflight plus post-seed 12-table fingerprint proof. Before-and-after row-by-row MD5 fingerprints (`MD5(sorted MD5(to_jsonb(row)::text))`) of the 12 critical production tables exclude the 2 pinned synthetic IDs. Any real-row drift or synthetic isolation failure rolls back.
5. Zero external side effects. No HTTP route, no email send, no QBO/Notion writes, no `068` alteration. The JSON receipt contains zero secrets, connection strings, or PII.
6. Stale deployments or instances cannot bypass the deadline or reopen a revoked gate.
7. Unknown outcomes are never replayed.

Default-OFF invocation (offline rehearsal only):

```bash
node --experimental-strip-types --import ./test/register.mjs scripts/stage2c-production-safe-entry-seed.mts \
  --authorize-stage2c-production-safe-entry \
  --approval-file ./approval.json \
  --approval-sha256 <sha256> \
  --database-url "$A2_TEST_DATABASE_URL"
```

Without `--authorize-stage2c-production-safe-entry` the CLI refuses. This PR does not run the seeder against live Neon.

## Inputs checklist

- [ ] Only `TEST_INV_S901` (emoro) and `TEST_INV_S902` (emporo)
- [ ] `billing_docs.is_test=true`, `invoices.inactive=true`
- [ ] Recipient exactly `zhuyubskl@gmail.com`, empty CC/BCC
- [ ] Authoritative tax + companion PDFs and SHA-256 hashes recorded
- [ ] At most two single-use approvals
- [ ] 15 minute approval window, 10 minute undo window, 90 second remaining-window floor
- [ ] Live send gate opened only for the approved brand window

## Steps (future, not this PR) — HOLD / UNAPPROVED

1. Isolated seed on a non-production database after explicit authorization.
   Production safe-entry live execution: keep the local-only URL guard on the original seeder; require a separate Pat authorization and SHA-256-verified approval manifest; rehearse on an isolated database; never point the seeder at live Neon until that later approval.
2. Approve one synthetic invoice.
3. Enqueue, wait out the 10 minute undo window.
4. Dispatch with mock or later approved live transport.
5. Treat unknown as frozen. Never retry unknown.

## Combined 2C+D emergency recovery

1. Owner close-only gate for both brands (`send_enabled=false`, `revoked=true`).
2. Run the offline watchdog with `--run` only against an isolated database if a session deadline passed and no request arrived.
3. The online watchdog route and CLI stay default-OFF. Cron activation is **HOLD / UNAPPROVED**.
4. Do not replay unknown sends. Read back outbox/barrier/gate rows and log the incident. Do not reopen a revoked gate.

## Credential retention vs revocation (future decision, not this PR)

- Encrypted production env stays unset in Stage 2A.
- After a later approved 2C window, Pat chooses retain-for-reconcile versus revoke-refresh-token. Either choice is recorded; this PR does neither.

## Evidence template

- Fixture hashes
- Approval id, expiry, recipient
- Approval manifest SHA-256, window, and verified target identity
- 12-table before/after fingerprints
- Outbox id and family barrier state
- Gate row `(org_id, business)`
- Approval: **UNAPPROVED — offline ready only**
