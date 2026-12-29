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

1. Card A — live `069` apply stays HOLD. Do not run the repo CLI or raw SQL. A separately approved frozen one-shot bundle (`apply-069.sh`) will be prepared outside this repo.
2. Card A2 — live `070` apply stays HOLD. Do not run the repo CLI or raw SQL. A separately approved frozen one-shot bundle (`apply-070.sh`) will be prepared outside this repo.
3. Card B — void the pinned legacy queued row
4. Card C — seed a new run-scoped session
5. Card D — config window, independent bind of the **new** READY deployment id, controlled send to `zhuyubskl@gmail.com` only, then pre-authorized shutdown
6. Card E — pause/restore the six OpenClaw jobs from a verbatim crontab backup

Repo `069`/`070` apply CLIs and the raw SQL wrapper stay hard-disabled for production. Live apply, if later approved, uses a separate frozen one-shot bundle outside this repo, following the proven 067/068 pattern: `apply-069.sh` / `apply-070.sh`, pinned hashes, maintenance fence, encrypted backup no older than 60 minutes plus a PITR anchor, and one transaction. That bundle is not in this PR. Live remains HOLD.

Default-OFF flags, all left OFF until the matching card is signed: `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED`, `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED`, `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED`, `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED`, `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`, `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED`, `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED`, `STAGE2CD_PRODUCTION_ADMISSION_ENABLED`, `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`.

Card D enable list: send, approval, synthetic probe, reconcile, watchdog, legacy void only if card B is in the same window, `STAGE2CD_PRODUCTION_ADMISSION_ENABLED`, and `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`. Customer send stays OFF. Card D post-confirm health requires `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED=true`. Close-only stays available while that flag is OFF.

Card D4 removal list: the same temporary flags opened for the window, including watchdog and `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`.

Card D send authorization is bound to the independently confirmed READY deployment created after temporary flags are enabled. The previous READY deployment id is rejected. Never auto-resend. Abnormal ending uses the pre-authorized shutdown path: close-only, delete temporary flags, same-SHA lockback deploy, cron restore. Third-layer SQL runs only after layers 1 and 2 fail and Pat explicitly authorizes it.

On any failure: close-only, keep audit rows, leave flags OFF. A queued row left by an aborted new session needs a new approval; the seed authorization cannot be reused.
