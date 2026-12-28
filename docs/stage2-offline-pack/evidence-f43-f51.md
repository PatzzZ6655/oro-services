# F43–F62 evidence table

F59–F62 implementation commit: `be8251c75bcb89cd0f69b16a1ba1a68b66f94c89`. The pull-request head is the branch tip on PR #410 after this documentation update. Line numbers refer to the Stage 2A tree.

| Finding | Files | Tests |
| --- | --- | --- |
| F43 isolation + matrix + seeder | `src/lib/platform/invoices/synthetic-isolation.ts`, `scripts/seed-stage2c-synthetic-fixtures.mts` | `F43 unified synthetic predicate requires is_test, inactive, and TEST_INV_S` |
| F44 2B probe 0 writes | `invoice-gmail-handler.ts`, `production-send.ts` `probeProductionGmailReadiness` | `F44 Stage 2B probe performs 0 DB writes and does not require a gate row` |
| F45 exact OAuth scopes | `src/lib/platform/gmail-production/oauth.ts` | `F45 exact least-privilege scopes reject empty, broad, and unknown grants` |
| F46 close-only gate, org binding, hard expiry | `invoice-gmail-handler.ts`, `production-send.ts` `atomicBeforePost`, `send-gate.ts` | `F46 atomicBeforePost binds org_id+business and fail-closes missing gate` |
| F47 synthetic guard order | `source-record.ts` `loadAuthoritativeInvoiceSource` | `F47 real invoice in synthetic mode fails before attachment reads` |
| F48 Gmail inbox only | `flags.ts` `PAT_PRIVATE_TEST_INBOXES` | `F48 Stage 2 recipient stays on the Gmail inbox only` |
| F49 10m + 15m + 90s | `send-window.ts`, handler approve expiry | `F49/F50 gate OFF, expired window, version drift, forged recipient, concurrent send, unknown freeze` |
| F50 isolated PG 18 negatives | `test/phase9b2-stage2a-pg.test.mts` | same F49/F50 test plus ledger append-only assertions |
| F51 split gates + V1.1 | `docs/phase-9b2-stage2-offline-design-v1.1.md`, `docs/stage2-offline-pack/` | rehearsal report `docs/stage2-offline-pack/offline-rehearsal-report.md` |
| F52 absolute deadline, clock_timestamp, revoked latch, watchdog | `send-gate.ts`, `send-window.ts`, `production-send.ts` `atomicBeforePost`, `scripts/stage2-gate-watchdog.mts` | `F52 watchdog locks an expired open gate with zero later requests`, `F52 close-only always sets revoked true` |
| F53 pinned synthetic binding, atomic budget, pre-POST recheck | `synthetic-isolation.ts`, `send-window.ts`, `invoice-gmail-handler.ts`, `atomicBeforePost` | `F53 budget rejects S903, missing hashes, and revocation does not restore budget` |
| F54 four-stage version/hash CAS | `production-send.ts` `assertApprovalSendGuard`, `atomicBeforePost` | `F54 version drift is rejected at enqueue and prePOST` |
| F55 strict seeder URL, expected DB, atomic seed | `scripts/seed-stage2c-synthetic-fixtures.mts`, `local-db-url.ts` | `F55 seeder URL parser rejects substring host tricks` |
| F56 jobs isolation + 12-table fingerprints | jobs list/calendar/aftercare/reminders filters, `test/phase9b2-stage2a-compat-pg.test.mts` | `F43/F56 compatibility: 12 existing-table fingerprints stay identical after Stage 2C fixtures` |
| F57 exclusive probe mode | `flags.ts`, `invoice-gmail-handler.ts` | `F57 exclusive probe mode rejects writes even if SEND is accidentally on` |
| F58 dual-brand handler rehearsal | `test/phase9b2-stage2a-rehearsal.test.mts` | `isolated mock rehearsal covers Stage 2B/2C/2D positive and negative flows` |
| F59 atomic budget + approval insert | `send-window.ts` `createStage2SyntheticApprovalAtomically`, `invoice-gmail-handler.ts` approve | `F59 concurrent handler approve keeps max 2 authorizations and never restores budget` |
| F60 pinned-only production synthetic path | `synthetic-isolation.ts`, `production-send.ts`, `atomicBeforePost` | `F60 handler rejects unpinned synthetic numbers and real transport blocks direct helper` |
| F61 explicit session deadline and final clock | `send-gate.ts` `writeLiveSendGate`, `invoice-gmail-handler.ts` gate-enable, `atomicBeforePost` | `F61 gate enable requires explicit deadline and rejects reopen or extend`, `F61 long lock wait crossing session deadline locks back before stamp` |
| F62 URL hardening and safe-entry docs | `local-db-url.ts`, `runbook-2c.md`, `runbook-2d.md`, V1.1 | `F62 local DB URL rejects query overrides and multi-host disguises` |
