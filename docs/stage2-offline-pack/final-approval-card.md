# Final approval card — Stage 2C+D production admission package

**UNAPPROVED — offline ready only.**

This card is the one-page review surface for the admission / execution / recovery package. It does not authorize merge, Neon writes, flag changes, cron edits, or email.

| Item | State |
| --- | --- |
| Base | `main` after PR #414 |
| Production DB | still pre-069, 7-row ledger, until card A |
| Legacy gates | both revoked |
| Legacy queued row | `144e4f05-af05-4be6-bf6b-92acbd3621dc` attempt 0 |
| Recipient | `zhuyubskl@gmail.com` only |
| Forbidden branch | `br-dry-field-a79cq56f` |
| Customer send | permanently isolated |

Staged cards: `docs/stage2-offline-pack/staged-approval-cards-zh.md`

1. Card A — apply `069` in one transaction
2. Apply `070` in a later approved transaction
3. Card B — void the pinned legacy queued row
4. Card C — seed a new run-scoped session
5. Card D — controlled send to `zhuyubskl@gmail.com` only
6. Card E — pause/restore the six OpenClaw jobs from a verbatim crontab backup

On any failure: close-only, keep audit rows, leave flags OFF. A queued row left by an aborted new session needs a new approval; the seed authorization cannot be reused.
