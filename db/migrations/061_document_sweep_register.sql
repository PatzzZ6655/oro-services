-- Phase 3A: read-only periodic sweep register and document-router suggestions.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not alter platform.jobs, platform.documents, platform.email_outbox, or existing booking / report tables.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- Phase 3A stays suggestions-only: zero file moves, zero uploads, zero deletes, zero overwrites.
-- evidence_summary is redacted and must never contain raw ID, BSB, TFN, or account numbers.
-- Sensitive identity, health, tax, bank, and payroll documents stay sensitive_requires_manual = true.

CREATE TABLE IF NOT EXISTS platform.document_sweep_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  source_key text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('gmail_attachment', 'google_drive_file')),
  source_account text NOT NULL,
  external_id text NOT NULL,
  filename text NOT NULL DEFAULT '',
  mime_type text NOT NULL DEFAULT '',
  size_bytes bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  content_sha256 text NOT NULL DEFAULT '',
  business_key text NOT NULL DEFAULT '',
  dedupe_status text NOT NULL DEFAULT 'new' CHECK (dedupe_status IN ('new', 'exact_duplicate', 'candidate_new_version')),
  suggested_destination text NOT NULL CHECK (suggested_destination IN (
    'box_personal',
    'dropbox_emoro',
    'dropbox_emporo',
    'onedrive_study',
    'platform_job',
    'manual_review'
  )),
  suggested_folder_path text NOT NULL DEFAULT '',
  confidence text NOT NULL DEFAULT 'low' CHECK (confidence IN ('high', 'medium', 'low')),
  sensitive_requires_manual boolean NOT NULL DEFAULT false,
  evidence_summary text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'approved', 'skipped', 'duplicate')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_key <> ''),
  CHECK (source_account <> ''),
  CHECK (external_id <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS document_sweep_items_source_key
  ON platform.document_sweep_items (source_key);

CREATE INDEX IF NOT EXISTS document_sweep_items_content_sha256
  ON platform.document_sweep_items (content_sha256);

CREATE INDEX IF NOT EXISTS document_sweep_items_business_key
  ON platform.document_sweep_items (business_key);

CREATE INDEX IF NOT EXISTS document_sweep_items_destination
  ON platform.document_sweep_items (suggested_destination, status, created_at DESC);

CREATE INDEX IF NOT EXISTS document_sweep_items_sensitive
  ON platform.document_sweep_items (sensitive_requires_manual, status);
