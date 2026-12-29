# Final approval card — Stage 2C+D production admission package

**UNAPPROVED — offline ready only.**

This card is the one-page review surface for the admission / execution / recovery package. It does not authorize merge, Neon writes, flag changes, cron edits, email, or migration execution.

| Item | State |
| --- | --- |
| Base | `main` after PR #414 |
| Production DB | still pre-069, 7-row ledger, until card A |
| `069` SHA-256 | `8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a` unchanged |
| `070` SHA-256 | `926efe006a438bf1455d843d135267a3fa2da4c30ca12f661c25e13e90a94cde` |
| Ledger plan | exact 7 → 8 → 9 rows |
| Legacy gates | both revoked |
| Legacy queued row | `144e4f05-af05-4be6-bf6b-92acbd3621dc` attempt 0 |
| Recipient | `zhuyubskl@gmail.com` only |
| Forbidden branch | `br-dry-field-a79cq56f` |
| Customer send | permanently isolated |

Compatibility order: merged code accepts 7/8/9 only when schema matches; apply `069` then later `070`; never roll application code back after those applies. See `migration-plan.md`.

Staged cards: `docs/stage2-offline-pack/staged-approval-cards-zh.md`

1. Card A — apply `069` in one transaction
2. Card A2 — apply `070` in a later approved transaction
3. Card B — void the pinned legacy queued row
4. Card C — seed a new run-scoped session
5. Card D — config window, independent bind of the **new** READY deployment id, controlled send to `zhuyubskl@gmail.com` only, then pre-authorized shutdown
6. Card E — pause/restore the six OpenClaw jobs from a verbatim crontab backup

Production `069`/`070` apply is hard-disabled in this PR (`production_apply_disabled`). The raw `069_production_apply.sql` wrapper raises and cannot apply. Card D post-confirm health requires `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED=true` for the real watchdog tick; close-only stays available while that flag is OFF. D3 send authorization is a separate default-OFF entry (`STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`) and is not derived from seed or bind approval.

Card D send authorization is bound to the independently confirmed READY deployment created after temporary flags are enabled. The previous READY deployment id is rejected. Never auto-resend. Abnormal ending uses the pre-authorized shutdown path: close-only, delete temporary flags, same-SHA lockback deploy, cron restore. Third-layer SQL runs only after layers 1 and 2 fail and Pat explicitly authorizes it.

On any failure: close-only, keep audit rows, leave flags OFF. A queued row left by an aborted new session needs a new approval; the seed authorization cannot be reused.
