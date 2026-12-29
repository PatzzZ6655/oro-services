-- Reviewed single-transaction wrapper for migration 069.
-- DO NOT EXECUTE from this PR. Isolated rehearsal / later approved window only.
-- Never touch br-dry-field-a79cq56f. Never apply 068 or 070 from this file.
-- Fail-closed: any check or lock timeout rolls the whole transaction back.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  ledger_count integer;
  already integer;
BEGIN
  SELECT count(*) INTO ledger_count FROM platform.schema_migrations;
  IF ledger_count <> 7 THEN
    RAISE EXCEPTION '069 apply refused: expected 7-row pre-069 ledger, found %', ledger_count;
  END IF;
  SELECT count(*) INTO already
    FROM platform.schema_migrations
   WHERE migration_id = '069_phase9b2_stage2cd_session_recovery.sql';
  IF already <> 0 THEN
    RAISE EXCEPTION '069 apply refused: ledger already contains 069';
  END IF;
  IF to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL THEN
    RAISE EXCEPTION '069 apply refused: 069 tables already present';
  END IF;
END $$;

-- Apply db/migrations/069_phase9b2_stage2cd_session_recovery.sql next, then:
-- SELECT platform.register_schema_migration(
--   '069_phase9b2_stage2cd_session_recovery.sql',
--   '8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a',
--   'stage2cd-apply-069',
--   'single-transaction 069 apply'
-- );
-- Prefer scripts/stage2cd-apply-069.mts so the file bytes and checksum stay bound.

DO $$
BEGIN
  IF to_regclass('platform.invoice_gmail_controlled_session') IS NULL
     OR to_regclass('platform.invoice_gmail_session_gate') IS NULL
     OR to_regclass('platform.invoice_gmail_session_fixture') IS NULL
     OR to_regclass('platform.invoice_gmail_void_audit') IS NULL THEN
    RAISE EXCEPTION '069 apply refused: 069 tables missing after apply';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM platform.schema_migrations
     WHERE migration_id = '069_phase9b2_stage2cd_session_recovery.sql'
       AND checksum = '8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a'
  ) THEN
    RAISE EXCEPTION '069 apply refused: ledger checksum mismatch';
  END IF;
END $$;

COMMIT;
