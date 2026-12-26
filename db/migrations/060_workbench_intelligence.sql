-- Phase 2-1: mobile workbench sync cursors, evidence events, and review queue.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- Does not alter platform.jobs, platform.email_outbox, or existing booking / report tables.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- legal_entity_id / business stay the billing entity (emoro / emporo), decoupled from trade.
-- cursor_token is reserved for Gmail historyId / Calendar syncToken. Phase 2-1 still uses
-- windowed reads plus seen-ID dedupe on (source, external_id).
-- Review items stay preview-only in this phase: approved is not executed, and email text
-- can never auto-approve or auto-execute a row.

CREATE TABLE IF NOT EXISTS platform.workbench_sync_cursors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  source text NOT NULL CHECK (source IN ('gmail', 'calendar', 'platform')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  window_start timestamptz,
  window_end timestamptz,
  cursor_token text NOT NULL DEFAULT '',
  last_success_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'stale', 'error')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workbench_sync_cursors_source_business
  ON platform.workbench_sync_cursors (org_id, source, business);

CREATE INDEX IF NOT EXISTS workbench_sync_cursors_status
  ON platform.workbench_sync_cursors (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS platform.workbench_evidence_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  source text NOT NULL CHECK (source IN ('gmail', 'calendar', 'platform')),
  external_id text NOT NULL,
  thread_id text NOT NULL DEFAULT '',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  matched_job_id text,
  match_status text NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('matched', 'ambiguous_manual', 'unmatched')),
  summary text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL,
  payload_hash text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workbench_evidence_events_dedupe
  ON platform.workbench_evidence_events (source, external_id);

CREATE INDEX IF NOT EXISTS workbench_evidence_events_job
  ON platform.workbench_evidence_events (matched_job_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS workbench_evidence_events_match
  ON platform.workbench_evidence_events (match_status, occurred_at DESC);

CREATE TABLE IF NOT EXISTS platform.workbench_review_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text,
  kind text NOT NULL CHECK (kind IN (
    'email_draft',
    'sms_draft',
    'reschedule_request',
    'booking_conflict',
    'ambiguous_match',
    'outbox_pending',
    'financial_change'
  )),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent', 'normal')),
  draft_version integer NOT NULL DEFAULT 1,
  evidence_snapshot_hash text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'executed', 'failed', 'dismissed')),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CHECK (legal_entity_id = business),
  CHECK (draft_version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS workbench_review_items_idempotency
  ON platform.workbench_review_items (idempotency_key);

CREATE INDEX IF NOT EXISTS workbench_review_items_queue
  ON platform.workbench_review_items (status, priority, created_at DESC);

CREATE INDEX IF NOT EXISTS workbench_review_items_job
  ON platform.workbench_review_items (job_id, created_at DESC);
