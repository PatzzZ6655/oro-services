-- One missed-step alert per job, per gap, per Melbourne day.
-- Apply on the platform copy branch br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.

CREATE TABLE IF NOT EXISTS platform.missed_step_alerts (
  job_id text NOT NULL,
  kind text NOT NULL,
  alerted_on text NOT NULL,
  PRIMARY KEY (job_id, kind, alerted_on)
);
