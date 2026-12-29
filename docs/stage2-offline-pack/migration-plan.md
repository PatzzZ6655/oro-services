# Migration plan — 069 unchanged, 070 additive

**UNAPPROVED — offline ready only.** This PR does not execute any migration against Neon.

## Frozen checksums

| File | SHA-256 | Status |
| --- | --- | --- |
| `068_phase9b2_stage1_production_gmail.sql` | `b59a178578e535937db070f1554cab01fbd0cde8b7eca4b0238c89fe70d2e622` | merged, untouched |
| `069_phase9b2_stage2cd_session_recovery.sql` | `8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a` | merged in PR #414, **must stay unchanged** |
| `070_phase9b2_stage2cd_production_admission.sql` | `926efe006a438bf1455d843d135267a3fa2da4c30ca12f661c25e13e90a94cde` | new, not applied |

`069` is not edited. Any new schema lives only in `070`.

## Exact ledger whitelist

Production `platform.schema_migrations` is accepted only as one of these exact sets.

**7 rows — current production, pre-069**

1. `056_email_outbox_invoice_lifecycle.sql`
2. `063_schema_migration_ledger.sql`
3. `064_invoice_lifecycle_backfill_audit.sql`
4. `065_invoice_lifecycle_backfill.sql`
5. `066_invoice_lifecycle_atomic_write.sql`
6. `067_a9b2_gmail_anti_duplication.sql`
7. `068_phase9b2_stage1_production_gmail.sql`

**8 rows — after approved 069 apply**

- the 7 rows above
- `069_phase9b2_stage2cd_session_recovery.sql`

**9 rows — after approved 070 apply**

- the 8 rows above
- `070_phase9b2_stage2cd_production_admission.sql`

Any other count or id fails closed.

## Code / migration compatibility order

1. **Before this PR merges.** Production code expects the 7-row ledger. Production DB is still pre-069.
2. **This PR merges and auto-deploys, migrations still unapplied.** New code accepts 7, 8, or 9 rows, and only when schema objects match the ledger. Merge alone must not fail-close the existing path. Do not apply `069` or `070` as part of the merge deploy.
3. **Card A live apply stays HOLD.** Do not run `scripts/stage2cd-apply-069.mts` or the raw SQL wrapper against production. A later separately approved frozen bundle `apply-069.sh`, prepared outside this repo, would apply `069` + ledger in one transaction. Ledger would become 8 rows.
4. **Card A2 live apply stays HOLD.** Do not run `scripts/stage2cd-apply-070.mts` against production. A later separately approved frozen bundle `apply-070.sh` would apply `070` + ledger in one transaction. Ledger would become 9 rows.
5. **After `069` or `070`.** Rolling application code back to pre-PR `main` is not safe. The old code requires an exact 7-row ledger. Production rollback is forward-fix / close-only.

Do not DROP `069` or `070` objects in production. Do not apply either migration from this PR.
