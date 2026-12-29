# Production controlled-entry — staged, default-OFF

**UNAPPROVED. Not executable from this PR.** Nothing below has been executed against Neon, Vercel, OpenClaw, or Gmail.

Seed and void CLIs stay default-OFF. `--production-mode` is rejected unless `STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true`. Even then, live execution remains HOLD until Pat signs the matching Chinese approval card.

## Staged deploy sequence

1. Merging this PR auto-deploys `main`. The deployed code accepts the current production 7-row ledger through `068`, the post-069 8-row ledger, or the post-070 9-row ledger. Merge alone must not fail-close the existing safe-entry path.
2. `069` and its `platform.schema_migrations` ledger row must be applied later, together, in one transaction, inside a separately approved window. Use `scripts/stage2cd-apply-069.mts` or `docs/stage2-offline-pack/069_production_apply.sql`. `lock_timeout` is 5s. Any failed check rolls back.
3. `070` and its ledger row are a second separately approved transaction after `069`.
4. After `070`, seed/void/runner require the persisted window, raw manifest hash, code SHA, and deployment anchor.
5. If `069` or `070` has been applied, rolling the application back to pre-PR code is not a safe rollback. The only production rollback is forward-fix / close-only.
6. Exact ledger whitelist and compatibility order: `docs/stage2-offline-pack/migration-plan.md`. Merged `069` SHA-256 stays `8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a`. This PR executes no migration.

## Card D deployment pin

Enabling temporary flags creates a new Vercel deployment ID on the same SHA. The send manifest must pin that new READY deployment id, never the previous READY id. Independent confirmation binds the new id into the DB before send. Runner, gate open, and approve fail closed unless the runtime deployment id matches the bound id. Card D pre-authorizes close-only, temporary-flag deletion, same-SHA lockback deploy, and cron restore. Third-layer SQL needs separate explicit authorization.

## Six OpenClaw crontab jobs — finalized pause / restore

These six jobs are the only OpenClaw crontab lines this window may pause:

- `chase_check`
- `visit_alert`
- `invoice_reminders`
- `platform_sync`
- `notion_backup`
- `intro_bounce`

Do not edit `vercel.json`. Do not pause `/api/platform/parallel-import?report=1`.

Pause, only after card approval:

1. On the OpenClaw VM, run `crontab -l > /root/openclaw-crontab.pre-stage2cd.txt`.
2. Record `sha256sum /root/openclaw-crontab.pre-stage2cd.txt`.
3. Comment out only the six job lines named above. Leave every other line unchanged.
4. Confirm `crontab -l` no longer schedules those six jobs and still contains every other original line.

Restore, after the window or on abort:

1. Restore from `/root/openclaw-crontab.pre-stage2cd.txt`. Do not rewrite schedules from memory.
2. Confirm `sha256sum` of the restored crontab file matches the pre-pause digest for the six jobs, and confirm the Vercel cron is unchanged.

## Operational shutdown before any later seed or void (HOLD)

1. Independent backup of `br-soft-paper-a7pdzxfd`. Never touch `br-dry-field-a79cq56f`.
2. Set every production Gmail flag OFF, including send, approval, synthetic probe, reconcile, watchdog, customer send, and legacy void. Also leave `STAGE2CD_PRODUCTION_ADMISSION_ENABLED` OFF until the matching card is signed.
3. Confirm both legacy gates are already `send_enabled=false` and `revoked=true`. If they are not, run close-only and verify both gate rows before continuing.
4. Pause the six OpenClaw jobs using the finalized steps above.
5. Apply `069` then `070`, each in its own approved transaction. Record both checksums.
6. Independent read-only post-check: ledger checksums, tables, triggers, unchanged `068` checksum, both legacy gates still closed and revoked.
7. Controlled void of only outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc` to `zhuyubskl@gmail.com` only.
8. New run-scoped session seed from an independently approved manifest.
9. Deterministic runner only after a later explicit approval. Recipient remains `zhuyubskl@gmail.com` only.
10. On any failure, close-only again, keep audit rows, and leave flags OFF. If the new session left a queued row, use the aborted-session void with a new approval. Do not reuse the seed authorization.

## Lock order

Every recovery write uses: advisory lock → session row → gates in fixed business order (`emoro`, then `emporo`) → outbox/barrier.

## Rollback

Do not run the isolated DROP rollback against production. After `069`/`070`, production recovery is forward-fix / close-only: revoke gates, keep audit rows, never reopen.
