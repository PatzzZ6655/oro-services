-- Phase 9B-2 Stage 2C+D: controlled synthetic session recovery.
-- Additive only. Does not alter 068. Apply on local isolated PostgreSQL in this pull request.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Legacy invoice_gmail_send_gate rows stay in place and are never un-revoked by this migration.

ALTER TABLE platform.invoice_send_family_barrier
  DROP CONSTRAINT IF EXISTS invoice_send_family_barrier_state_check;

ALTER TABLE platform.invoice_send_family_barrier
  ADD CONSTRAINT invoice_send_family_barrier_state_check
  CHECK (state IN (
    'claimed',
    'in_flight',
    'sent',
    'legacy_sent',
    'unknown',
    'accepted_unverified',
    'stranded',
    'post_send_db_failed',
    'canceled'
  ));

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_controlled_session (
  session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id text NOT NULL,
  org_id text NOT NULL DEFAULT 'oro',
  status text NOT NULL CHECK (status IN ('seeded', 'open', 'closed', 'revoked')),
  approval_sha256 text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  lockback_reason text NOT NULL DEFAULT '',
  CONSTRAINT invoice_gmail_controlled_session_run_id_present CHECK (run_id <> ''),
  CONSTRAINT invoice_gmail_controlled_session_created_by_present CHECK (created_by <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_controlled_session_run_id
  ON platform.invoice_gmail_controlled_session (run_id);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_controlled_session_one_active
  ON platform.invoice_gmail_controlled_session (org_id)
  WHERE status IN ('seeded', 'open');

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_session_gate (
  session_id uuid NOT NULL REFERENCES platform.invoice_gmail_controlled_session (session_id),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  send_enabled boolean NOT NULL DEFAULT false,
  revoked boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT '',
  PRIMARY KEY (session_id, org_id, business)
);

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_session_fixture (
  session_id uuid NOT NULL REFERENCES platform.invoice_gmail_controlled_session (session_id),
  invoice_number text NOT NULL,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text NOT NULL,
  notion_id text NOT NULL,
  tax_pdf_sha256 text NOT NULL,
  companion_pdf_sha256 text NOT NULL,
  PRIMARY KEY (session_id, invoice_number),
  CONSTRAINT invoice_gmail_session_fixture_invoice_present CHECK (invoice_number <> ''),
  CONSTRAINT invoice_gmail_session_fixture_job_present CHECK (job_id <> ''),
  CONSTRAINT invoice_gmail_session_fixture_notion_present CHECK (notion_id <> ''),
  CONSTRAINT invoice_gmail_session_fixture_tax_hash_present CHECK (tax_pdf_sha256 <> ''),
  CONSTRAINT invoice_gmail_session_fixture_companion_hash_present CHECK (companion_pdf_sha256 <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_session_fixture_invoice
  ON platform.invoice_gmail_session_fixture (invoice_number);

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_void_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  outbox_id uuid NOT NULL,
  invoice_number text NOT NULL,
  family_key text NOT NULL DEFAULT '',
  reason text NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_gmail_void_audit_reason_present CHECK (reason <> ''),
  CONSTRAINT invoice_gmail_void_audit_actor_present CHECK (actor <> ''),
  CONSTRAINT invoice_gmail_void_audit_invoice_present CHECK (invoice_number <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_void_audit_outbox
  ON platform.invoice_gmail_void_audit (outbox_id);
