-- Fields the schedule shadow compare reads. Production migrators do not run this file.
-- Apply it on Neon branch br-soft-paper-a7pdzxfd. Additive only.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS scheduled_end text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS google_calendar_event_id text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS scheduled_email_send boolean NOT NULL DEFAULT false;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS email_thread_id text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS schedule_contact_name text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS schedule_contact_phone text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS schedule_recipient text;
