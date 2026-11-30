-- Shadow automation log. New tables in the platform schema only.
-- Production migrators do not run this file. Apply it on Neon branch br-soft-paper-a7pdzxfd.

CREATE TABLE IF NOT EXISTS platform.automations (
  id text PRIMARY KEY,
  name text NOT NULL,
  make_scenario_id text NOT NULL,
  schedule text NOT NULL,
  hook_prefix text NOT NULL,
  definition text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.automation_runs (
  id text PRIMARY KEY,
  automation_id text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  mode text NOT NULL,
  inputs text NOT NULL,
  actions text NOT NULL,
  payloads text NOT NULL,
  errors text NOT NULL,
  compare_report text NOT NULL
);

CREATE INDEX IF NOT EXISTS platform_automation_runs_lookup ON platform.automation_runs (automation_id, started_at DESC);
