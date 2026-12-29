# DRAFT — production controlled-entry proposal

**UNAPPROVED. Not executable from this PR.**

Seed and void CLIs remain isolated-local only. `--production-mode` is rejected. This document is a later proposal, not an authorization. Nothing below has been executed.

## Staged deploy sequence

1. Merging this PR auto-deploys `main`. The deployed code accepts the current production 7-row ledger through `068`. It does not require `069` to be present, so merge alone must not fail-close the existing safe-entry path.
2. `069` and its `platform.schema_migrations` ledger row must be applied later, together, in one transaction, inside a separately approved window. Do not apply `069` as part of the merge deploy.
3. After that transaction, safe-entry accepts only the exact 8-row ledger, and only when the `069` tables and triggers also exist.
4. If `069` has been applied, rolling the application back to pre-PR code is not a safe rollback. The old code requires an exact 7-row ledger and would fail closed on the 8-row ledger. After `069`, the only production rollback is forward-fix / close-only. Do not DROP `069` objects in production.

## Operational shutdown before any later seed or void (HOLD)

These steps are draft only. They are not approved and must not be run from this PR.

1. Independent backup of `br-soft-paper-a7pdzxfd`. Never touch `br-dry-field-a79cq56f`.
2. Set every production Gmail flag OFF, including `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED`, `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED`, `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED`, `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED`, `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`, `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED`, and `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED`.
3. Confirm both legacy gates are already `send_enabled=false` and `revoked=true`. If they are not, run close-only and verify both gate rows before continuing.
4. Six openclaw crontab pause, only if separately approved. Stage 2C+D V2 paused these six openclaw crontab jobs on the openclaw VM and did not touch the Vercel cron:
   - `chase_check`
   - `visit_alert`
   - `invoice_reminders`
   - `platform_sync`
   - `notion_backup`
   - `intro_bounce`
   Pause steps:
   - On the openclaw VM, copy `crontab -l` verbatim before any change, including every schedule line and comment for the six jobs above.
   - Comment out or remove only those six job lines. Leave every other crontab line unchanged.
   - Do not edit `vercel.json`, and do not pause or alter the Vercel cron `/api/platform/parallel-import?report=1`.
   Restore steps:
   - After the window, restore the six jobs from the verbatim crontab copy. Do not rewrite schedules from memory.
   - Confirm the restored crontab matches the pre-pause copy for those six jobs, and confirm the Vercel cron is still unchanged.
5. Apply `069` and the ledger row in one transaction. Record the checksum.
6. Independent read-only post-check: ledger checksum, `069` tables, triggers, unchanged `068` checksum, both legacy gates still closed and revoked.
7. Controlled void of only outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc`.
8. New run-scoped session seed from an independently approved manifest.
9. Deterministic runner only after a later explicit approval.
10. On any failure, close-only again, keep audit rows, and leave flags OFF.

## Lock order

Every recovery write uses: advisory lock → session row → gates in fixed business order (`emoro`, then `emporo`) → outbox/barrier.

## Rollback

Do not run the isolated DROP rollback against production. After `069` is applied, production recovery is forward-fix / close-only: revoke gates, keep audit rows, never reopen.
