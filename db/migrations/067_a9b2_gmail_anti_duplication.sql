-- Phase 9B-2: Gmail API anti-duplication, 3-ID persistence, and attempt ledger.
-- Additive only. Apply only on local isolated PostgreSQL in this pull request.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not alter original invoice templates, A8 mock terminal status, or A10-A13.
-- reconciliation_ref remains the durable X-ORO-Outbox-Ref correlation key and is never overwritten.
-- provider_message_id is the Gmail API message resource id (response-only).
-- delivered_rfc_message_id is the final RFC Message-ID after transport acceptance.
-- logical_send_key is the frozen business-level send identity, invariant across transports.

ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS logical_send_key text NOT NULL DEFAULT '';
ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS provider_message_id text NOT NULL DEFAULT '';
ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS delivered_rfc_message_id text NOT NULL DEFAULT '';
ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT '';
ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS revision_key text NOT NULL DEFAULT '';

UPDATE platform.email_outbox
   SET logical_send_key = lower(org_id) || ':' || business || ':tax_invoice:'
     || replace(lower(coalesce(invoice_id, '')), '-', '') || ':'
     || lower(coalesce(payload->>'invoiceNumber', '')) || ':a9b-send'
     || CASE
          WHEN coalesce(revision_key, '') <> '' THEN ':rev:' || lower(revision_key)
          ELSE ''
        END
 WHERE payload->>'a9bControlledTest' = 'true'
   AND coalesce(invoice_id, '') <> ''
   AND coalesce(payload->>'invoiceNumber', '') <> '';

UPDATE platform.email_outbox
   SET logical_send_key = idempotency_key
 WHERE logical_send_key = ''
   AND idempotency_key <> '';

CREATE UNIQUE INDEX IF NOT EXISTS email_outbox_logical_send_active
  ON platform.email_outbox (org_id, business, logical_send_key)
  WHERE logical_send_key <> ''
    AND NOT (
      status = 'canceled'
      AND claimed_at IS NULL
      AND claim_token IS NULL
    );

CREATE UNIQUE INDEX IF NOT EXISTS email_outbox_reconciliation_ref_unique
  ON platform.email_outbox (org_id, reconciliation_ref)
  WHERE reconciliation_ref <> '';

CREATE INDEX IF NOT EXISTS email_outbox_provider_message_id
  ON platform.email_outbox (provider_message_id)
  WHERE provider_message_id <> '';

CREATE INDEX IF NOT EXISTS email_outbox_delivered_rfc_message_id
  ON platform.email_outbox (delivered_rfc_message_id)
  WHERE delivered_rfc_message_id <> '';

CREATE OR REPLACE FUNCTION platform.email_outbox_protect_reconciliation_ref()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.reconciliation_ref <> ''
     AND NEW.reconciliation_ref IS DISTINCT FROM OLD.reconciliation_ref THEN
    RAISE EXCEPTION 'email_outbox.reconciliation_ref is immutable after insert'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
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
      AND table_row.relname = 'email_outbox'
      AND trigger_row.tgname = 'email_outbox_protect_reconciliation_ref'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER email_outbox_protect_reconciliation_ref
      BEFORE UPDATE ON platform.email_outbox
      FOR EACH ROW
      EXECUTE PROCEDURE platform.email_outbox_protect_reconciliation_ref();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS platform.email_send_attempt_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  logical_send_key text NOT NULL,
  outbox_id uuid NOT NULL,
  claim_token text NOT NULL,
  attempt_no integer NOT NULL,
  transport text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_send_attempt_ledger_logical_send_key_present CHECK (logical_send_key <> ''),
  CONSTRAINT email_send_attempt_ledger_claim_token_present CHECK (claim_token <> ''),
  CONSTRAINT email_send_attempt_ledger_attempt_no_positive CHECK (attempt_no > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS email_send_attempt_ledger_claim
  ON platform.email_send_attempt_ledger (outbox_id, claim_token);

CREATE INDEX IF NOT EXISTS email_send_attempt_ledger_logical
  ON platform.email_send_attempt_ledger (org_id, business, logical_send_key, created_at);

CREATE OR REPLACE FUNCTION platform.email_send_attempt_ledger_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'platform.email_send_attempt_ledger is append-only and rejects %', TG_OP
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
      AND table_row.relname = 'email_send_attempt_ledger'
      AND trigger_row.tgname = 'email_send_attempt_ledger_append_only'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER email_send_attempt_ledger_append_only
      BEFORE UPDATE OR DELETE ON platform.email_send_attempt_ledger
      FOR EACH ROW
      EXECUTE PROCEDURE platform.email_send_attempt_ledger_reject_mutation();
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger_row
    JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
    JOIN pg_namespace AS schema_row ON schema_row.oid = table_row.relnamespace
    WHERE schema_row.nspname = 'platform'
      AND table_row.relname = 'email_send_attempt_ledger'
      AND trigger_row.tgname = 'email_send_attempt_ledger_append_only_truncate'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER email_send_attempt_ledger_append_only_truncate
      BEFORE TRUNCATE ON platform.email_send_attempt_ledger
      FOR EACH STATEMENT
      EXECUTE PROCEDURE platform.email_send_attempt_ledger_reject_mutation();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS platform.email_send_revision_auth (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  logical_send_key text NOT NULL,
  revision_key text NOT NULL,
  approved_live_revision_id text NOT NULL,
  approved_tax_pdf_sha256 text NOT NULL,
  approved_companion_pdf_sha256 text NOT NULL DEFAULT '',
  approved_recipient text NOT NULL,
  authorized_by text NOT NULL,
  reason text NOT NULL,
  consumed_at timestamptz,
  consumed_by_outbox_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_send_revision_auth_logical_send_key_present CHECK (logical_send_key <> ''),
  CONSTRAINT email_send_revision_auth_revision_key_present CHECK (revision_key <> ''),
  CONSTRAINT email_send_revision_auth_live_revision_present CHECK (approved_live_revision_id <> ''),
  CONSTRAINT email_send_revision_auth_tax_hash_present CHECK (approved_tax_pdf_sha256 <> ''),
  CONSTRAINT email_send_revision_auth_recipient_present CHECK (approved_recipient <> ''),
  CONSTRAINT email_send_revision_auth_authorized_by_present CHECK (authorized_by <> ''),
  CONSTRAINT email_send_revision_auth_reason_present CHECK (btrim(reason) <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS email_send_revision_auth_key
  ON platform.email_send_revision_auth (org_id, business, logical_send_key, revision_key);
