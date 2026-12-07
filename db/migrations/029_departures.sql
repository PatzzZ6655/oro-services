-- Native Depart claims. Additive only. Apply on the platform copy branch, never production.

CREATE TABLE IF NOT EXISTS platform.departures (
  job_id text PRIMARY KEY,
  visit_number integer NOT NULL,
  departed_at timestamptz NOT NULL,
  notion_visit_id text NOT NULL DEFAULT '',
  result_text text NOT NULL DEFAULT ''
);
