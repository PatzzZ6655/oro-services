-- Phase 9B-2 Stage 1: production Gmail family barrier, one-time approval,
-- durable attachments, live send gate, and a production-only attempt ledger.
-- Proposal only. Apply on local isolated PostgreSQL in this pull request.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not modify 067, A8 mock terminal status, A9B synthetic tables, or invoice templates.
-- 067 alone is insufficient for F26/F27: see docs/phase-9b2-stage1-production-gmail.md.

CREATE TABLE IF NOT EXISTS platform.invoice_send_family_barrier (
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  family_key text NOT NULL,
  base_family_key text NOT NULL,
  invoice_id text NOT NULL,
  invoice_number text NOT NULL,
  root_invoice_id text NOT NULL DEFAULT '',
  revision_key text NOT NULL DEFAULT '',
  http_post_started_at timestamptz,
  state text NOT NULL CHECK (state IN (
    'claimed',
    'in_flight',
    'sent',
    'legacy_sent',
    'unknown',
    'accepted_unverified',
    'stranded',
    'post_send_db_failed'
  )),
  path text NOT NULL CHECK (path IN ('legacy_smtp', 'gmail_api_https')),
  claim_token text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  outbox_id uuid,
  last_error text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_send_family_barrier_family_key_present CHECK (family_key <> ''),
  CONSTRAINT invoice_send_family_barrier_base_key_present CHECK (base_family_key <> ''),
  CONSTRAINT invoice_send_family_barrier_invoice_id_present CHECK (invoice_id <> ''),
  CONSTRAINT invoice_send_family_barrier_invoice_number_present CHECK (invoice_number <> ''),
  CONSTRAINT invoice_send_family_barrier_claim_token_present CHECK (claim_token <> ''),
  PRIMARY KEY (org_id, business, family_key)
);

CREATE INDEX IF NOT EXISTS invoice_send_family_barrier_base
  ON platform.invoice_send_family_barrier (org_id, business, base_family_key);

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_send_attempt_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  family_key text NOT NULL,
  outbox_id uuid,
  claim_token text NOT NULL,
  attempt_no integer NOT NULL,
  path text NOT NULL CHECK (path IN ('legacy_smtp', 'gmail_api_https')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_gmail_send_attempt_ledger_family_key_present CHECK (family_key <> ''),
  CONSTRAINT invoice_gmail_send_attempt_ledger_claim_token_present CHECK (claim_token <> ''),
  CONSTRAINT invoice_gmail_send_attempt_ledger_attempt_no_positive CHECK (attempt_no > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_send_attempt_ledger_claim
  ON platform.invoice_gmail_send_attempt_ledger (family_key, claim_token);

CREATE INDEX IF NOT EXISTS invoice_gmail_send_attempt_ledger_family
  ON platform.invoice_gmail_send_attempt_ledger (org_id, business, family_key, created_at);

CREATE OR REPLACE FUNCTION platform.invoice_gmail_send_attempt_ledger_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'platform.invoice_gmail_send_attempt_ledger is append-only and rejects %', TG_OP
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
      AND table_row.relname = 'invoice_gmail_send_attempt_ledger'
      AND trigger_row.tgname = 'invoice_gmail_send_attempt_ledger_append_only'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER invoice_gmail_send_attempt_ledger_append_only
      BEFORE UPDATE OR DELETE ON platform.invoice_gmail_send_attempt_ledger
      FOR EACH ROW
      EXECUTE PROCEDURE platform.invoice_gmail_send_attempt_ledger_reject_mutation();
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger_row
    JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
    JOIN pg_namespace AS schema_row ON schema_row.oid = table_row.relnamespace
    WHERE schema_row.nspname = 'platform'
      AND table_row.relname = 'invoice_gmail_send_attempt_ledger'
      AND trigger_row.tgname = 'invoice_gmail_send_attempt_ledger_append_only_truncate'
      AND NOT trigger_row.tgisinternal
  ) THEN
    CREATE TRIGGER invoice_gmail_send_attempt_ledger_append_only_truncate
      BEFORE TRUNCATE ON platform.invoice_gmail_send_attempt_ledger
      FOR EACH STATEMENT
      EXECUTE PROCEDURE platform.invoice_gmail_send_attempt_ledger_reject_mutation();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS platform.invoice_send_approval (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  family_key text NOT NULL,
  invoice_id text NOT NULL,
  invoice_number text NOT NULL,
  invoice_version text NOT NULL,
  revision_key text NOT NULL DEFAULT '',
  tax_pdf_sha256 text NOT NULL,
  companion_pdf_sha256 text NOT NULL,
  from_header text NOT NULL,
  to_header text NOT NULL,
  cc_header text NOT NULL DEFAULT '',
  bcc_header text NOT NULL DEFAULT '',
  subject text NOT NULL,
  body_sha256 text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  consumed_at timestamptz,
  consumed_by text,
  authorized_by text NOT NULL,
  body_text text NOT NULL DEFAULT '',
  send_mode text NOT NULL DEFAULT 'synthetic_probe' CHECK (send_mode IN ('synthetic_probe', 'customer')),
  notion_id text NOT NULL DEFAULT '',
  root_invoice_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_send_approval_family_key_present CHECK (family_key <> ''),
  CONSTRAINT invoice_send_approval_invoice_id_present CHECK (invoice_id <> ''),
  CONSTRAINT invoice_send_approval_invoice_number_present CHECK (invoice_number <> ''),
  CONSTRAINT invoice_send_approval_version_present CHECK (invoice_version <> ''),
  CONSTRAINT invoice_send_approval_tax_hash_present CHECK (tax_pdf_sha256 <> ''),
  CONSTRAINT invoice_send_approval_companion_hash_present CHECK (companion_pdf_sha256 <> ''),
  CONSTRAINT invoice_send_approval_from_present CHECK (from_header <> ''),
  CONSTRAINT invoice_send_approval_to_present CHECK (to_header <> ''),
  CONSTRAINT invoice_send_approval_subject_present CHECK (subject <> ''),
  CONSTRAINT invoice_send_approval_body_hash_present CHECK (body_sha256 <> ''),
  CONSTRAINT invoice_send_approval_authorized_by_present CHECK (authorized_by <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_send_approval_active_family
  ON platform.invoice_send_approval (org_id, business, family_key)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS platform.invoice_send_attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  store_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('tax_invoice', 'companion')),
  filename text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/pdf',
  content bytea NOT NULL,
  byte_size integer NOT NULL,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_send_attachment_store_key_present CHECK (store_key <> ''),
  CONSTRAINT invoice_send_attachment_filename_present CHECK (filename <> ''),
  CONSTRAINT invoice_send_attachment_sha256_present CHECK (sha256 <> ''),
  CONSTRAINT invoice_send_attachment_byte_size_positive CHECK (byte_size > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_send_attachment_store_kind
  ON platform.invoice_send_attachment (org_id, business, store_key, kind);

ALTER TABLE platform.invoice_send_approval ADD COLUMN IF NOT EXISTS body_text text NOT NULL DEFAULT '';
ALTER TABLE platform.invoice_send_approval ADD COLUMN IF NOT EXISTS send_mode text NOT NULL DEFAULT 'synthetic_probe';
ALTER TABLE platform.invoice_send_approval ADD COLUMN IF NOT EXISTS notion_id text NOT NULL DEFAULT '';
ALTER TABLE platform.invoice_send_approval ADD COLUMN IF NOT EXISTS root_invoice_id text NOT NULL DEFAULT '';
ALTER TABLE platform.invoice_send_family_barrier ADD COLUMN IF NOT EXISTS root_invoice_id text NOT NULL DEFAULT '';
ALTER TABLE platform.invoice_send_family_barrier ADD COLUMN IF NOT EXISTS http_post_started_at timestamptz;

CREATE TABLE IF NOT EXISTS platform.invoice_published_pdf (
  invoice_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  invoice_number text NOT NULL,
  live_version text NOT NULL,
  tax_pdf_sha256 text NOT NULL,
  companion_pdf_sha256 text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_published_pdf_invoice_id_present CHECK (invoice_id <> ''),
  CONSTRAINT invoice_published_pdf_version_present CHECK (live_version <> ''),
  CONSTRAINT invoice_published_pdf_tax_hash_present CHECK (tax_pdf_sha256 <> ''),
  CONSTRAINT invoice_published_pdf_companion_hash_present CHECK (companion_pdf_sha256 <> '')
);

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_send_gate (
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  send_enabled boolean NOT NULL DEFAULT false,
  revoked boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, business)
);
