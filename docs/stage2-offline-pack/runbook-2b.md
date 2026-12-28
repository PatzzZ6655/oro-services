# Stage 2B runbook — OAuth + read-only probe

**UNAPPROVED — offline ready only.** Do not execute against live Gmail until Pat gives a later explicit approval.

## Inputs checklist

- [ ] `INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED=true`
- [ ] `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` is not `true`
- [ ] `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` is not `true`
- [ ] Customer send remains OFF
- [ ] Production OAuth scopes are exactly `gmail.send` + `gmail.metadata`
- [ ] Recipient lock remains `zhuyubskl@gmail.com`
- [ ] No `invoice_gmail_send_gate` row is required

## Steps (future, not this PR)

1. Confirm flags above.
2. Owner calls `mode: "probe"` only.
3. Confirm `writes: 0` and `overallOk` against the three fixed probe IDs.
4. Confirm approve/enqueue/dispatch/cancel/reconcile/gate-enable are rejected.
5. If needed, owner close-only gate with explicit `org_id` + `business` + `enabled: false`.

## Evidence template

- Probe response JSON (`writes`, `overallOk`, `schema068`)
- Gate table row count before/after probe
- Flag snapshot
- Approval: **UNAPPROVED — offline ready only**
