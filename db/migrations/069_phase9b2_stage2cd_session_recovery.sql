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
  CONSTRAINT invoice_gmail_controlled_session_created_by_present CHECK (created_by <> ''),
  CONSTRAINT invoice_gmail_controlled_session_approval_sha256_format CHECK (approval_sha256 ~ '^[a-f0-9]{64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_gmail_controlled_session_approval_sha256
  ON platform.invoice_gmail_controlled_session (approval_sha256);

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

CREATE OR REPLACE FUNCTION platform.invoice_gmail_void_audit_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'platform.invoice_gmail_void_audit is append-only and rejects %', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$fn$;

DROP TRIGGER IF EXISTS invoice_gmail_void_audit_append_only ON platform.invoice_gmail_void_audit;
CREATE TRIGGER invoice_gmail_void_audit_append_only
  BEFORE UPDATE OR DELETE ON platform.invoice_gmail_void_audit
  FOR EACH ROW
  EXECUTE PROCEDURE platform.invoice_gmail_void_audit_reject_mutation();

CREATE OR REPLACE FUNCTION platform.invoice_gmail_controlled_session_reject_reopen()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF OLD.status IN ('closed', 'revoked') THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.run_id IS DISTINCT FROM OLD.run_id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.approval_sha256 IS DISTINCT FROM OLD.approval_sha256
       OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'platform.invoice_gmail_controlled_session terminal rows are immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.status IN ('closed', 'revoked') AND NEW.status IN ('seeded', 'open') THEN
    RAISE EXCEPTION 'platform.invoice_gmail_controlled_session cannot reopen a terminal session'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS invoice_gmail_controlled_session_immutable ON platform.invoice_gmail_controlled_session;
CREATE TRIGGER invoice_gmail_controlled_session_immutable
  BEFORE UPDATE ON platform.invoice_gmail_controlled_session
  FOR EACH ROW
  EXECUTE PROCEDURE platform.invoice_gmail_controlled_session_reject_reopen();

CREATE OR REPLACE FUNCTION platform.invoice_gmail_session_gate_reject_reopen()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF OLD.revoked IS TRUE AND (NEW.revoked IS NOT TRUE OR NEW.send_enabled IS TRUE) THEN
    RAISE EXCEPTION 'platform.invoice_gmail_session_gate cannot reopen a revoked session gate'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS invoice_gmail_session_gate_immutable ON platform.invoice_gmail_session_gate;
CREATE TRIGGER invoice_gmail_session_gate_immutable
  BEFORE UPDATE ON platform.invoice_gmail_session_gate
  FOR EACH ROW
  EXECUTE PROCEDURE platform.invoice_gmail_session_gate_reject_reopen();

CREATE OR REPLACE FUNCTION platform.email_outbox_reject_voided_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF coalesce(OLD.payload->>'voided', '') = 'true' OR coalesce(OLD.last_error, '') LIKE 'stage2cd_legacy_queued%' THEN
    IF NEW.status IS DISTINCT FROM 'canceled'
       OR NEW.canceled_at IS NULL
       OR coalesce(NEW.payload->>'voided', '') <> 'true'
       OR coalesce(NEW.payload->>'retryable', '') <> 'false'
       OR NEW.attempt_count IS DISTINCT FROM OLD.attempt_count
       OR NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id
       OR NEW.sent_at IS DISTINCT FROM OLD.sent_at
       OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN
      RAISE EXCEPTION 'voided never-accepted outbox rows are immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS email_outbox_voided_immutable ON platform.email_outbox;
CREATE TRIGGER email_outbox_voided_immutable
  BEFORE UPDATE ON platform.email_outbox
  FOR EACH ROW
  EXECUTE PROCEDURE platform.email_outbox_reject_voided_mutation();
