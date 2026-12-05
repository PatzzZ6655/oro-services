-- Status edit audit. Apply only on br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Additive. Production migrators do not run this file. Nothing is dropped.

CREATE TABLE IF NOT EXISTS platform.status_edits (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  actor text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
