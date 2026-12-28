import type { IsolatedPg } from "./isolated-pg";

/**
 * Local disposable PostgreSQL fixture only. Never a production migration.
 * Adds the isolated mock terminal status used by A8 tests.
 */
export const A8_MOCK_OUTBOX_FIXTURE_SQL = `
ALTER TABLE platform.email_outbox DROP CONSTRAINT IF EXISTS email_outbox_status_check;

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
    FROM pg_constraint
   WHERE conrelid = 'platform.email_outbox'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%status%queued%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE platform.email_outbox DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE platform.email_outbox
  ADD CONSTRAINT email_outbox_status_check
  CHECK (status IN ('queued', 'canceled', 'sending', 'sent', 'unknown', 'failed', 'mock_delivered'));

ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false;
`.trim();

export const A8_LIFECYCLE_MIGRATIONS = [
  "056_email_outbox_invoice_lifecycle.sql",
  "063_schema_migration_ledger.sql",
  "064_invoice_lifecycle_backfill_audit.sql",
  "066_invoice_lifecycle_atomic_write.sql",
  "065_invoice_lifecycle_backfill.sql",
  "067_a9b2_gmail_anti_duplication.sql",
] as const;

export async function applyA8MockOutboxFixture(db: IsolatedPg): Promise<void> {
  await db.query(A8_MOCK_OUTBOX_FIXTURE_SQL);
}
