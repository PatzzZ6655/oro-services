# Stage 2C runbook — dual-brand dual-PDF controlled self-send

**UNAPPROVED — offline ready only.** Do not seed live Neon or send mail until Pat gives a later explicit approval.

## Inputs checklist

- [ ] Only `TEST_INV_S901` (emoro) and `TEST_INV_S902` (emporo)
- [ ] `billing_docs.is_test=true`, `invoices.inactive=true`
- [ ] Recipient exactly `zhuyubskl@gmail.com`, empty CC/BCC
- [ ] Authoritative tax + companion PDFs and SHA-256 hashes recorded
- [ ] At most two single-use approvals
- [ ] 15 minute approval window, 10 minute undo window, 90 second remaining-window floor
- [ ] Live send gate opened only for the approved brand window

## Steps (future, not this PR)

1. Isolated seed on a non-production database after explicit authorization.
   Production safe-entry (not this PR): keep the local-only URL guard; require a separate Pat authorization; rehearse on an isolated database; never point the seeder at live Neon.
2. Approve one synthetic invoice.
3. Enqueue, wait out the 10 minute undo window.
4. Dispatch with mock or later approved live transport.
5. Treat unknown as frozen. Never retry unknown.

## Combined 2C+D emergency recovery

1. Owner close-only gate for both brands (`send_enabled=false`, `revoked=true`).
2. Run the offline watchdog with `--run` only against an isolated database if a session deadline passed and no request arrived.
3. Do not replay unknown sends. Read back outbox/barrier/gate rows and log the incident. Do not reopen a revoked gate.

## Credential retention vs revocation (future decision, not this PR)

- Encrypted production env stays unset in Stage 2A.
- After a later approved 2C window, Pat chooses retain-for-reconcile versus revoke-refresh-token. Either choice is recorded; this PR does neither.

## Evidence template

- Fixture hashes
- Approval id, expiry, recipient
- Outbox id and family barrier state
- Gate row `(org_id, business)`
- Approval: **UNAPPROVED — offline ready only**
