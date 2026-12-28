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

1. Separately approved target database identity. Requires `--approval-file` and `--approval-sha256`. The signed SHA-256 must match the exact approval bytes. `window_start` / `window_end`, `code_sha`, and `plan_sha256` are checked **before** any `pg.Client` is created. Production mode pins the exact 5-tuple `holy-heart-67062063` / `br-soft-paper-a7pdzxfd` / `ep-floral-hill-a7fyjkwf` / `neondb` / `neondb_owner` and rejects empty project/branch/endpoint. Isolated rehearsal requires `--isolated-test-mode` and cannot impersonate production. Database URL is read only from `STAGE2_SAFE_ENTRY_DATABASE_URL`, never argv. URL parsing rejects `host` / `hostaddr` / `options` / `endpoint` overrides. Control-plane endpoint mapping uses the URL hostname, not a settable session GUC alone. `br-dry-field-a79cq56f` is rejected. After connect, the first query is a read-only identity check, before any schema or business-table query.
2. Exact fixture hashes for all 4 deterministic watermarked PDFs (`TEST_INV_S901` Emoro tax + companion, `TEST_INV_S902` Emporo tax + companion) must be declared in the approval manifest and verified before writing a single byte.
3. Atomic seed transaction (`BEGIN` … `COMMIT`/`ROLLBACK`) with `pg_advisory_xact_lock`. Idempotent re-entry only when every pinned field matches, including lifecycle row, exact billing_docs count on the pinned job, published PDF identity, and SHA-256 recomputed from stored PDF bytes. Any partial, conflicting, extra, corrupted, or real record fails closed. Receipt cleanliness is checked before `COMMIT`. An uncertain `COMMIT` is reported as `status: "unknown"` and is never auto-retried.
4. Read-only preflight plus post-seed 12-table fingerprint proof. Before-and-after NULL-safe MD5 fingerprints of the 12 critical production tables exclude only fully verified pinned synthetic records. Pre/post real-row counts, non-empty fingerprints, and a 7-object schema fingerprint are required. Any real-row drift or synthetic isolation failure rolls back. The live DB `clock_timestamp()` is checked again immediately before commit.
5. Zero external side effects. No HTTP route, no email send, no QBO/Notion writes, no `068` alteration. The JSON receipt contains zero secrets, connection strings, or PII.
6. Stale deployments or instances cannot bypass the deadline or reopen a revoked gate.
7. Unknown outcomes are never replayed. Fatal/unknown send outcomes immediately close both brands.

The 12-table comparison is **not** an external concurrency freeze. A later live run requires an approved write-free maintenance window plus an independent post-commit readback. This PR does not perform that live run.

Default-OFF invocation (offline rehearsal only):

```bash
STAGE2_SAFE_ENTRY_DATABASE_URL="$A2_TEST_DATABASE_URL" \
node --experimental-strip-types --import ./test/register.mjs scripts/stage2c-production-safe-entry-seed.mts \
  --authorize-stage2c-production-safe-entry \
  --isolated-test-mode \
  --approval-file ./approval.json \
  --approval-sha256 <sha256> \
  --code-sha <git-sha>
```

Without `--authorize-stage2c-production-safe-entry` the CLI refuses. `--database-url` is rejected. This PR does not run the seeder against live Neon.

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
5. Treat unknown as frozen. Never retry unknown. Close both brands immediately.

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
- Approval manifest SHA-256, window, code SHA, and verified target identity
- 12-table before/after fingerprints and real-row counts
- Independent post-commit readback
- Outbox id and family barrier state
- Gate row `(org_id, business)`
- Approval: **UNAPPROVED — offline ready only**
