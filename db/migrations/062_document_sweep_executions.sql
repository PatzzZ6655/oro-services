-- Phase 3B: authorized Copy → Verify → Register execution ledger.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not alter platform.jobs, platform.documents, platform.document_sweep_items,
-- platform.email_outbox, or existing booking / report tables.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- Phase 3B stays dry-run by default: zero live Box / Dropbox / OneDrive / Drive writes,
-- zero deletes, zero moves, and zero overwrites of original files.
-- Rows are append-only. Do not UPDATE or DELETE execution ledger rows.
-- Sensitive documents require explicit_sensitive_approval = true for that exact item.
-- Live mode stays blocked until Pat authorizes live execution with a server opt-in flag.

CREATE TABLE IF NOT EXISTS platform.document_sweep_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sweep_item_id text NOT NULL,
  idempotency_key text NOT NULL,
  mode text NOT NULL DEFAULT 'dry_run' CHECK (mode IN ('dry_run', 'live')),
  approved_by text NOT NULL DEFAULT '',
  approved_at timestamptz,
  explicit_sensitive_approval boolean NOT NULL DEFAULT false,
  destination text NOT NULL CHECK (destination IN (
    'box_personal',
    'dropbox_emoro',
    'dropbox_emporo',
    'onedrive_study',
    'platform_job'
  )),
  destination_folder_path text NOT NULL DEFAULT '',
  resolved_filename text NOT NULL DEFAULT '',
  source_sha256 text NOT NULL DEFAULT '',
  copied_sha256 text NOT NULL DEFAULT '',
  verified_match boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN (
    'approved',
    'copied',
    'verified',
    'registered',
    'failed',
    'blocked'
  )),
  block_reason text NOT NULL DEFAULT '',
  error_message text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sweep_item_id <> ''),
  CHECK (idempotency_key <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS document_sweep_executions_idempotency_key
  ON platform.document_sweep_executions (idempotency_key);

CREATE INDEX IF NOT EXISTS document_sweep_executions_item
  ON platform.document_sweep_executions (sweep_item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS document_sweep_executions_status
  ON platform.document_sweep_executions (status, created_at DESC);
