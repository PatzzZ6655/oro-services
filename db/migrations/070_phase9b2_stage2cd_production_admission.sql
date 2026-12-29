-- Phase 9B-2 Stage 2C+D: production admission window and one-shot receipts.
-- Additive only. Does not alter 068 or 069. This pull request does not apply it to Neon.

ALTER TABLE platform.invoice_gmail_controlled_session
  ADD COLUMN IF NOT EXISTS window_start timestamptz,
  ADD COLUMN IF NOT EXISTS window_end timestamptz,
  ADD COLUMN IF NOT EXISTS code_sha text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS deployment_anchor text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS deployment_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS previous_deployment_id text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_admission_receipt (
  approval_sha256 text PRIMARY KEY,
  kind text NOT NULL,
  run_id text NOT NULL DEFAULT '',
  code_sha text NOT NULL,
  deployment_anchor text NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  deployment_id text NOT NULL DEFAULT '',
  actor text NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT invoice_gmail_admission_receipt_sha_format CHECK (approval_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT invoice_gmail_admission_receipt_kind_present CHECK (kind <> ''),
  CONSTRAINT invoice_gmail_admission_receipt_code_sha_format CHECK (code_sha ~ '^[a-f0-9]{40}$'),
  CONSTRAINT invoice_gmail_admission_receipt_anchor_present CHECK (deployment_anchor <> ''),
  CONSTRAINT invoice_gmail_admission_receipt_actor_present CHECK (actor <> ''),
  CONSTRAINT invoice_gmail_admission_receipt_window_order CHECK (window_end > window_start)
);

CREATE TABLE IF NOT EXISTS platform.invoice_gmail_deployment_binding (
  session_id uuid PRIMARY KEY REFERENCES platform.invoice_gmail_controlled_session (session_id),
  deployment_id text NOT NULL,
  previous_deployment_id text NOT NULL,
  code_sha text NOT NULL,
  approval_sha256 text NOT NULL,
  evidence_sha256 text NOT NULL,
  actor text NOT NULL,
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT invoice_gmail_deployment_binding_id_present CHECK (deployment_id <> ''),
  CONSTRAINT invoice_gmail_deployment_binding_previous_present CHECK (previous_deployment_id <> ''),
  CONSTRAINT invoice_gmail_deployment_binding_ids_differ CHECK (deployment_id <> previous_deployment_id),
  CONSTRAINT invoice_gmail_deployment_binding_code_sha_format CHECK (code_sha ~ '^[a-f0-9]{40}$'),
  CONSTRAINT invoice_gmail_deployment_binding_sha_format CHECK (approval_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT invoice_gmail_deployment_binding_evidence_format CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT invoice_gmail_deployment_binding_actor_present CHECK (actor <> '')
);

CREATE OR REPLACE FUNCTION platform.invoice_gmail_deployment_binding_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'invoice_gmail_deployment_binding is append-only';
END;
$$;

DROP TRIGGER IF EXISTS invoice_gmail_deployment_binding_append_only ON platform.invoice_gmail_deployment_binding;
CREATE TRIGGER invoice_gmail_deployment_binding_append_only
  BEFORE UPDATE OR DELETE ON platform.invoice_gmail_deployment_binding
  FOR EACH ROW
  EXECUTE FUNCTION platform.invoice_gmail_deployment_binding_immutable();

CREATE OR REPLACE FUNCTION platform.invoice_gmail_admission_receipt_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'invoice_gmail_admission_receipt is append-only';
END;
$$;

DROP TRIGGER IF EXISTS invoice_gmail_admission_receipt_append_only ON platform.invoice_gmail_admission_receipt;
CREATE TRIGGER invoice_gmail_admission_receipt_append_only
  BEFORE UPDATE OR DELETE ON platform.invoice_gmail_admission_receipt
  FOR EACH ROW
  EXECUTE FUNCTION platform.invoice_gmail_admission_receipt_immutable();
