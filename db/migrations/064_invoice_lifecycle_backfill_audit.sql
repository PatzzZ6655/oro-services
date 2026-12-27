-- A2 PR-2: invoice lifecycle backfill audit and current review state.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not alter 056_email_outbox_invoice_lifecycle.sql or rewrite legacy status, paid_date, or amount_ex_gst.
-- Does not insert fabricated already-applied migration rows or invoice adjudications.
-- Audit rows are append-only. UPDATE, DELETE, and TRUNCATE are rejected at the schema level.
-- review_state pending_manual_review must never be read as draft, unpaid, or chaseable.

CREATE SCHEMA IF NOT EXISTS platform;

CREATE OR REPLACE FUNCTION platform.invoice_valid_calendar_date(p_value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $fn$
DECLARE
  parsed date;
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN false;
  END IF;
  IF btrim(p_value) !~ '^\d{4}-\d{2}-\d{2}' THEN
    RETURN false;
  END IF;
  BEGIN
    parsed := left(btrim(p_value), 10)::date;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN to_char(parsed, 'YYYY-MM-DD') = left(btrim(p_value), 10);
END;
$fn$;

CREATE TABLE IF NOT EXISTS platform.invoice_lifecycle_backfill_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notion_id text NOT NULL,
  business text NOT NULL,
  legacy_status text,
  legacy_paid_date text,
  legacy_amount_ex_gst numeric,
  document_status text,
  delivery_status text,
  payment_status text,
  review_state text NOT NULL CHECK (review_state IN ('auto_mapped', 'pending_manual_review', 'manually_adjudicated')),
  mapping_rule text NOT NULL,
  paid_date_precision text NOT NULL CHECK (paid_date_precision IN ('date_only', 'none')),
  adjudicated_by text,
  adjudicated_at timestamptz,
  batch_id text NOT NULL,
  write_source text,
  lifecycle_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_lifecycle_backfill_audit_notion_id_present CHECK (notion_id <> ''),
  CONSTRAINT invoice_lifecycle_backfill_audit_batch_present CHECK (batch_id <> '')
);

CREATE INDEX IF NOT EXISTS invoice_lifecycle_backfill_audit_invoice
  ON platform.invoice_lifecycle_backfill_audit (notion_id, created_at DESC);

CREATE INDEX IF NOT EXISTS invoice_lifecycle_backfill_audit_review
  ON platform.invoice_lifecycle_backfill_audit (review_state, created_at DESC);

CREATE TABLE IF NOT EXISTS platform.invoice_lifecycle_review (
  notion_id text PRIMARY KEY,
  review_state text NOT NULL CHECK (review_state IN ('auto_mapped', 'pending_manual_review', 'manually_adjudicated')),
  lifecycle_version integer NOT NULL DEFAULT 1 CHECK (lifecycle_version >= 1),
  legacy_status_seen text,
  legacy_paid_date_seen text,
  last_write_source text,
  last_event_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_lifecycle_review_notion_id_present CHECK (notion_id <> '')
);

CREATE INDEX IF NOT EXISTS invoice_lifecycle_review_state
  ON platform.invoice_lifecycle_review (review_state, updated_at DESC);

CREATE OR REPLACE FUNCTION platform.invoice_lifecycle_audit_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'platform.invoice_lifecycle_backfill_audit is append-only and rejects %', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$fn$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger_row
    JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
    JOIN pg_namespace AS schema_row ON schema_row.oid = table_row.relnamespace
    WHERE schema_row.nspname = 'platform'
      AND table_row.relname = 'invoice_lifecycle_backfill_audit'
      AND trigger_row.tgname = 'invoice_lifecycle_backfill_audit_append_only'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER invoice_lifecycle_backfill_audit_append_only
      BEFORE UPDATE OR DELETE ON platform.invoice_lifecycle_backfill_audit
      FOR EACH ROW
      EXECUTE PROCEDURE platform.invoice_lifecycle_audit_reject_mutation();
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger_row
    JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
    JOIN pg_namespace AS schema_row ON schema_row.oid = table_row.relnamespace
    WHERE schema_row.nspname = 'platform'
      AND table_row.relname = 'invoice_lifecycle_backfill_audit'
      AND trigger_row.tgname = 'invoice_lifecycle_backfill_audit_append_only_truncate'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER invoice_lifecycle_backfill_audit_append_only_truncate
      BEFORE TRUNCATE ON platform.invoice_lifecycle_backfill_audit
      FOR EACH STATEMENT
      EXECUTE PROCEDURE platform.invoice_lifecycle_audit_reject_mutation();
  END IF;
END $$;
