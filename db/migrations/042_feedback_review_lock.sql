-- One tenant rating per job, plus a stored outcome. Additive only.
-- Apply on br-soft-paper-a7pdzxfd, never production.

ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS platform_feedback_job_uidx
  ON platform.feedback ((replace(lower(job_id), '-', '')));
