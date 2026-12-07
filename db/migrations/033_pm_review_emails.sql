-- One property-manager review email per job. Additive only.
-- Apply on br-soft-paper-a7pdzxfd, never production.

CREATE TABLE IF NOT EXISTS platform.pm_review_emails (
  job_id text PRIMARY KEY,
  business text NOT NULL,
  status text NOT NULL,
  score integer NOT NULL,
  comment text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  reply_to text NOT NULL DEFAULT '',
  callback_id text NOT NULL DEFAULT '',
  queued_at timestamptz,
  sent_at timestamptz
);
