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
2. Approve one synthetic invoice.
3. Enqueue, wait out the 10 minute undo window.
4. Dispatch with mock or later approved live transport.
5. Treat unknown as frozen. Never retry unknown.

## Evidence template

- Fixture hashes
- Approval id, expiry, recipient
- Outbox id and family barrier state
- Gate row `(org_id, business)`
- Approval: **UNAPPROVED — offline ready only**
