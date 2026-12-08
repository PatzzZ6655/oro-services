-- One depart reminder per visit. Additive only.
-- Apply on the platform copy branch br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.

CREATE TABLE IF NOT EXISTS platform.depart_reminders (
  visit_key text PRIMARY KEY,
  job_id text NOT NULL,
  alerted_start text NOT NULL
);
