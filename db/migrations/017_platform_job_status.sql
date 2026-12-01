-- View of Notion status. Notion remains the editor. Additive only.
-- needs_follow_up is a separate flag and is not a Status option.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_main text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_sub text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_raw text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS needs_follow_up boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS platform.tenant_chases (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  step integer NOT NULL,
  status_snapshot text NOT NULL,
  next_status text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  phone text NOT NULL DEFAULT '',
  tenant_name text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  brand text NOT NULL DEFAULT '',
  pm_email text NOT NULL DEFAULT '',
  thread_id text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  reminded_at timestamptz,
  stopped_at timestamptz,
  booked_start text NOT NULL DEFAULT '',
  intended_status text NOT NULL DEFAULT ''
);

ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS tenant_name text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS brand text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS pm_email text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS thread_id text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS booked_start text NOT NULL DEFAULT '';
ALTER TABLE platform.tenant_chases ADD COLUMN IF NOT EXISTS intended_status text NOT NULL DEFAULT '';
