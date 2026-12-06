-- One row marks the first time Pat's Telegram alerts included real jobs.
-- Overdue chases and past visits from before that moment are not sent.
-- Additive. Apply only on the Neon test branch.

CREATE TABLE IF NOT EXISTS platform.pat_alert_seed (
  id text PRIMARY KEY,
  seeded_at timestamptz NOT NULL DEFAULT now()
);
