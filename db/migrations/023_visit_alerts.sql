-- One Telegram alert per booked visit. Apply only on the Neon test branch.
-- Additive. A changed start time no longer matches alerted_start, so that visit can alert again.

CREATE TABLE IF NOT EXISTS platform.visit_alerts (
  visit_key text PRIMARY KEY,
  job_id text NOT NULL,
  alerted_start text NOT NULL,
  alerted_at timestamptz NOT NULL DEFAULT now()
);
