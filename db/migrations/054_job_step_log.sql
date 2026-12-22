-- Append-only Steps record board. Existing inferred ticks stay on platform.jobs.
-- Additive only. Do not apply on production br-dry-field-a79cq56f.

CREATE TABLE IF NOT EXISTS platform.job_step_log (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  step_key text NOT NULL,
  outcome text NOT NULL DEFAULT 'done',
  contact_id text NOT NULL DEFAULT '',
  contact_label text NOT NULL DEFAULT '',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  appointment_at timestamptz,
  source text NOT NULL DEFAULT 'manual',
  note text NOT NULL DEFAULT '',
  checklist_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS job_step_log_job_idx
  ON platform.job_step_log (job_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS job_step_log_job_step_idx
  ON platform.job_step_log (job_id, step_key, recorded_at DESC);

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS keys_collected_at timestamptz;
