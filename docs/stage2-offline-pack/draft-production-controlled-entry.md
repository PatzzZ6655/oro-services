# DRAFT — production controlled-entry proposal

**UNAPPROVED. Not executable from this PR.**

Seed and void CLIs remain isolated-local only. `--production-mode` is rejected. This document is a later proposal, not an authorization.

## Why staged

Merging this PR auto-deploys `main`. Production currently has a 7-row migration ledger through `068`. Requiring an 8-row ledger before `069` is applied would fail-close the existing safe-entry path. The whitelist therefore accepts exactly the pre-069 7-row set **or** the post-069 8-row set. Recovery operations still require `069` tables and fail closed if the schema is absent or partial.

## Proposed later sequence (HOLD)

1. Independent backup of `br-soft-paper-a7pdzxfd`. Never touch `br-dry-field-a79cq56f`.
2. All production Gmail flags OFF, including `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED`.
3. Maintenance window. Six-cron pause only if separately approved.
4. Apply `069` through the existing ledger-checked migration path, single transaction, checksum recorded.
5. Independent read-only post-check of ledger checksum, 069 tables, triggers, and unchanged 068 checksum.
6. Controlled void of only outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc` after both legacy gates are already `revoked=true`.
7. New run-scoped session seed from an independently approved manifest.
8. Deterministic runner only after a later explicit approval.

## Rollback

Do not run the isolated DROP rollback against production. Production recovery is forward-fix / close-only: revoke gates, keep audit rows, never reopen.
