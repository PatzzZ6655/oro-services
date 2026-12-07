-- Native completion-email queue. Additive only. Apply on the platform copy branch, never production.

CREATE TABLE IF NOT EXISTS platform.completion_emails (
  job_id text PRIMARY KEY,
  business text NOT NULL,
  status text NOT NULL,
  subject text NOT NULL DEFAULT '',
  html text NOT NULL DEFAULT '',
  message_id text NOT NULL DEFAULT '',
  queued_at timestamptz,
  sent_at timestamptz
);
