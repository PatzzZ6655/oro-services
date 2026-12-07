-- Native Leave claims. Additive only. Apply on the platform copy branch, never production.

CREATE TABLE IF NOT EXISTS platform.leaves (
  visit_id text PRIMARY KEY,
  job_id text NOT NULL,
  outcome text NOT NULL,
  left_at timestamptz NOT NULL,
  result_text text NOT NULL DEFAULT ''
);
