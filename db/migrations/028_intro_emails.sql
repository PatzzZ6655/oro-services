-- Native intro queue. Additive only. Apply on the platform copy branch, never production.
-- Production migrators do not run this file.

CREATE TABLE IF NOT EXISTS platform.intro_emails (
  job_id text PRIMARY KEY,
  business text NOT NULL,
  status text NOT NULL,
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  html text NOT NULL DEFAULT '',
  payload text NOT NULL DEFAULT '',
  to_address text NOT NULL DEFAULT '',
  message_id text NOT NULL DEFAULT '',
  queued_at timestamptz,
  sent_at timestamptz,
  native_source text NOT NULL DEFAULT 'platform'
);
