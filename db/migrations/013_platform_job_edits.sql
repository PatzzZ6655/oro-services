-- Platform-owned job records. Apply only on br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Additive. Production migrators do not run this file. Nothing is dropped.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS amount_ex_gst numeric(12, 2);
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS email_msg_id text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS last_schedule_emailed text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS edited_at timestamptz;

-- Tenants belong to the job. There is no property link.
CREATE TABLE IF NOT EXISTS platform.job_tenants (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  name text NOT NULL,
  phone text,
  email text
);

CREATE TABLE IF NOT EXISTS platform.job_edits (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  reason text NOT NULL,
  before_text text NOT NULL,
  after_text text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
