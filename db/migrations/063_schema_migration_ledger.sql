-- A2 PR-1: append-only schema migration ledger.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Creates platform.schema_migrations only. Does not execute or record any other migration.
-- Does not insert fabricated "already applied" rows.
-- migration_id is the exact migration filename. checksum is the 64-char lowercase hex SHA-256 of file content.
-- applied_by is an execution batch or operator identifier, never credentials.
-- Rows are append-only. UPDATE and DELETE are rejected at the schema level.

CREATE SCHEMA IF NOT EXISTS platform;

CREATE TABLE IF NOT EXISTS platform.schema_migrations (
  migration_id text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  applied_by text NOT NULL,
  notes text,
  CONSTRAINT schema_migrations_migration_id_present CHECK (migration_id <> ''),
  CONSTRAINT schema_migrations_checksum_sha256 CHECK (checksum ~ '^[0-9a-f]{64}$'),
  CONSTRAINT schema_migrations_applied_by_present CHECK (applied_by <> '')
);

CREATE OR REPLACE FUNCTION platform.schema_migrations_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'platform.schema_migrations is append-only and rejects %', TG_OP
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
      AND table_row.relname = 'schema_migrations'
      AND trigger_row.tgname = 'schema_migrations_append_only'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER schema_migrations_append_only
      BEFORE UPDATE OR DELETE ON platform.schema_migrations
      FOR EACH ROW
      EXECUTE PROCEDURE platform.schema_migrations_reject_mutation();
  END IF;
END $$;
