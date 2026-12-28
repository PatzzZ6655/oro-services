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
2. Confirm `send_enabled=false` for that `(org_id, business)` only.
3. Confirm expiry uses database `NOW()` and lock-back needs no human click.
4. Confirm enable is impossible on the decoupled close-only path.

## Evidence template

- Gate row before/after
- DB `NOW()` vs approval `expires_at`
- Outbox/barrier state if a send was in flight
- Approval: **UNAPPROVED — offline ready only**
