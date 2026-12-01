-- A follow-up flag beside the job. The status column is not used for this.
-- Test branch only. Additive. Nothing here sends mail.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS needs_follow_up boolean NOT NULL DEFAULT false;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS follow_email_state text;
ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS follow_plan text NOT NULL DEFAULT '';
