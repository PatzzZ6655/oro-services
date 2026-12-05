-- Key and landlord chase. Additive. Notion is not written.
-- telegram_callbacks matches the follow-up PR so either migration can create it.

ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS flow text NOT NULL DEFAULT 'tenant';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS business text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS when_date text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS when_time text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS all_day boolean NOT NULL DEFAULT false;
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS calendar_event_id text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS calendar_plan text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS asked_at timestamptz;
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS party_email text NOT NULL DEFAULT '';

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS reminder_paused_at timestamptz;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS reminder_pause_status text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS reminder_status_at_pause text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS reminder_chase_id text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS waiting_follow_date text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS waiting_follow_time text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS waiting_reminded_at timestamptz;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS waiting_calendar_plan text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS platform.telegram_callbacks (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.job_files (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  kind text NOT NULL,
  mime_type text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
