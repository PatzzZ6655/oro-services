-- Follow-up status and one company reply per job. Test branch only.
-- Additive. Nothing here sends mail.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_before_follow_up text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS follow_email_state text;
ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS follow_plan text NOT NULL DEFAULT '';
