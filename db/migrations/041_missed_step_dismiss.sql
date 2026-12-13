-- One dismissal per job, reminder kind, and occurrence.
-- Apply on the platform copy branch br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.

CREATE TABLE IF NOT EXISTS platform.missed_step_dismissals (
  job_id text NOT NULL,
  kind text NOT NULL,
  occurrence text NOT NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, kind, occurrence)
);
