-- Extra visits on a job. Visit 1 stays on platform.jobs.scheduled_at. Additive only.

CREATE TABLE IF NOT EXISTS platform.job_visits (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  position integer NOT NULL,
  visit_date text NOT NULL DEFAULT '',
  visit_time text NOT NULL DEFAULT '',
  place text NOT NULL DEFAULT '',
  event_id text NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS job_visits_job ON platform.job_visits (job_id);

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS detail_area text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS detail_time text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS detail_visits text;
