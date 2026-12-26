-- Phase 1A-4: 10-minute undo-send email outbox and Tax Invoice 3D state columns.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Existing platform.invoices.status, paid_date, INSERT lists, and SELECT queries stay valid.
-- New invoice columns have defaults so current writers keep working.
-- Does not alter platform.billing_docs, platform.service_catalogue, or platform.notion_backup_outbox.

CREATE TABLE IF NOT EXISTS platform.email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text,
  invoice_id text,
  channel text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'canceled', 'sending', 'sent', 'unknown', 'failed')),
  scheduled_send_at timestamptz NOT NULL,
  canceled_at timestamptz,
  claimed_at timestamptz,
  claim_token text,
  sent_at timestamptz,
  smtp_message_id text NOT NULL DEFAULT '',
  reconciliation_ref text NOT NULL DEFAULT '',
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS email_outbox_idempotency
  ON platform.email_outbox (idempotency_key);

-- Supports worker claims: status = 'queued' AND scheduled_send_at <= now()
-- with FOR UPDATE SKIP LOCKED.
CREATE INDEX IF NOT EXISTS email_outbox_claim
  ON platform.email_outbox (scheduled_send_at, created_at)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS email_outbox_smtp_message_id
  ON platform.email_outbox (smtp_message_id)
  WHERE smtp_message_id <> '';

CREATE INDEX IF NOT EXISTS email_outbox_reconciliation_ref
  ON platform.email_outbox (reconciliation_ref)
  WHERE reconciliation_ref <> '';

CREATE INDEX IF NOT EXISTS email_outbox_invoice
  ON platform.email_outbox (invoice_id)
  WHERE invoice_id IS NOT NULL;

ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS document_status text NOT NULL DEFAULT 'draft';
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'not_sent';
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid';
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS void_reason text;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS superseded_by_invoice_id text;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS credit_note_ref text;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS paid_amount_cents integer;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS paid_source text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invoices_document_status_check'
  ) THEN
    ALTER TABLE platform.invoices
      ADD CONSTRAINT invoices_document_status_check
      CHECK (document_status IN ('draft', 'issued', 'void', 'superseded', 'credited'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invoices_delivery_status_check'
  ) THEN
    ALTER TABLE platform.invoices
      ADD CONSTRAINT invoices_delivery_status_check
      CHECK (delivery_status IN ('not_sent', 'queued_undo', 'sent', 'delivery_unknown', 'failed'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invoices_payment_status_check'
  ) THEN
    ALTER TABLE platform.invoices
      ADD CONSTRAINT invoices_payment_status_check
      CHECK (payment_status IN ('unpaid', 'part_paid', 'paid', 'written_off'));
  END IF;
END $$;
