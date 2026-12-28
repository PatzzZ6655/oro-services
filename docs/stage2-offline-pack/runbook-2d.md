# Stage 2D runbook — auto lock-back and emergency kill-switch

**UNAPPROVED — offline ready only.**

## Inputs checklist

- [ ] Owner session
- [ ] Explicit `org_id=oro`
- [ ] Explicit `business=emoro|emporo`
- [ ] `enabled: false` / `sendEnabled: false`
- [ ] No requirement for `jobId`, invoice number, or `SEND_ENABLED=true`

## Steps (future, not this PR)

1. Call close-only `mode: "gate"`.
2. Confirm `send_enabled=false` and `revoked=true` for that `(org_id, business)` only.
3. Confirm expiry uses `clock_timestamp()` after row locks and lock-back needs no human click.
4. Confirm enable is impossible on the decoupled close-only path.
5. If zero requests arrive after the session deadline, the local-only watchdog can lock the gate on an isolated database.
6. Gate enable requires an explicit absolute `sessionDeadline`. Duplicate open, extend, or reopen after revoke is rejected.
7. `scripts/stage2-gate-watchdog.mts` is local-only today. Live independent shutdown is not deployed and needs separate formal approval.

## Evidence template

- Gate row before/after
- DB `NOW()` vs approval `expires_at`
- Outbox/barrier state if a send was in flight
- Approval: **UNAPPROVED — offline ready only**
