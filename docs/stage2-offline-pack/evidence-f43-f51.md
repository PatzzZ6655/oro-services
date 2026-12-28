# F43–F51 evidence table

Head commit is the pull-request head after this branch is pushed. Line numbers refer to the Stage 2A tree.

| Finding | Files | Tests |
| --- | --- | --- |
| F43 isolation + matrix + seeder | `src/lib/platform/invoices/synthetic-isolation.ts`, `scripts/seed-stage2c-synthetic-fixtures.mts`, production read filters listed in V1.1 | `F43 unified synthetic predicate requires is_test, inactive, and TEST_INV_S`, `F43 compatibility: 199 real invoices stay isolated from Stage 2C synthetic fixtures` |
| F44 2B probe 0 writes | `invoice-gmail-handler.ts`, `stage2-probe-client.ts`, `production-send.ts` `probeProductionGmailReadiness` | `F44 Stage 2B probe performs 0 DB writes and does not require a gate row`, `F44/F46 Stage 2B handler modes fail closed except probe and close-only gate` |
| F45 exact OAuth scopes | `src/lib/platform/gmail-production/oauth.ts` | `F45 exact least-privilege scopes reject empty, broad, and unknown grants`, `F45 omitted refresh scope requires tokeninfo and fails closed without it` |
| F46 close-only gate, org binding, hard expiry | `invoice-gmail-handler.ts`, `production-send.ts` `atomicBeforePost`, `send-window.ts`, `send-gate.ts` | `F46 atomicBeforePost binds org_id+business and fail-closes missing gate`, `F46 close-only gate does not require invoice identity or SEND_ENABLED` |
| F47 synthetic guard order | `source-record.ts` `loadAuthoritativeInvoiceSource` | `F47 real invoice in synthetic mode fails before attachment reads` |
| F48 Gmail inbox only | `flags.ts` `PAT_PRIVATE_TEST_INBOXES` | `F48 Stage 2 recipient stays on the Gmail inbox only` |
| F49 10m + 15m + 90s | `send-window.ts`, handler approve expiry | `F49/F50 gate OFF, expired window, version drift, forged recipient, concurrent send, unknown freeze` |
| F50 isolated PG 18 negatives | `test/phase9b2-stage2a-pg.test.mts` | same F49/F50 test plus ledger append-only assertions |
| F51 split gates + V1.1 | `docs/phase-9b2-stage2-offline-design-v1.1.md`, `docs/stage2-offline-pack/` | rehearsal report `docs/stage2-offline-pack/offline-rehearsal-report.md` |
