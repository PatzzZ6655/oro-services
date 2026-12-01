-- Parallel-run reports. Apply only on br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Additive. Production migrators do not run this file.

CREATE TABLE IF NOT EXISTS platform.parallel_reports (
  id text PRIMARY KEY,
  kind text NOT NULL,
  summary text NOT NULL,
  detail text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
