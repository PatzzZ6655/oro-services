-- Bricks + Agent job numbers stored beside a shadow quote.
-- This file is not applied by the pull request.
-- Apply it only on the platform test branch after approval. Do not run it on production.

CREATE TABLE IF NOT EXISTS platform.billing_agency_jobs (
  job_id text PRIMARY KEY,
  agency text NOT NULL DEFAULT 'bricks-agent',
  agency_job_number text NOT NULL DEFAULT '',
  reference_number text NOT NULL DEFAULT '',
  trade_url text NOT NULL DEFAULT '',
  thread_id text NOT NULL DEFAULT '',
  mailbox text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
