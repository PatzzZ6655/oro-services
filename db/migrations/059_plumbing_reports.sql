-- Phase 3A: modular plumbing inspection reports.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- legal_entity_id / business stay the billing entity (emoro / emporo), decoupled from trade.
-- agency_company_name is the company only. A property manager's personal name is never stored here.
-- Handyman jobs default to report_mode = none. A formal report needs an explicit staff override.
-- snapshot_hash freezes the printable report payload. Phase 3A stays preview/draft-only.

CREATE TABLE IF NOT EXISTS platform.plumbing_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text NOT NULL,
  report_number text NOT NULL,
  trade text NOT NULL CHECK (trade IN ('plumbing', 'handyman')),
  report_mode text NOT NULL CHECK (report_mode IN ('formal', 'none')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'voided')),
  property_summary text NOT NULL DEFAULT '',
  agency_company_name text NOT NULL DEFAULT '',
  inspection_date date,
  selected_modules_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  sections_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  photos_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot_hash text NOT NULL DEFAULT '',
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business),
  CHECK (
    (trade = 'handyman' AND report_mode IN ('formal', 'none'))
    OR (trade = 'plumbing' AND report_mode = 'formal')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS plumbing_reports_report_number
  ON platform.plumbing_reports (org_id, report_number);

CREATE INDEX IF NOT EXISTS plumbing_reports_job_id
  ON platform.plumbing_reports (org_id, job_id, created_at DESC);

CREATE INDEX IF NOT EXISTS plumbing_reports_status
  ON platform.plumbing_reports (status, inspection_date);
