-- Gmail API ids for Make's schedule threads. RFC Message-ID stays beside them for our SMTP replies.
-- Additive only. Apply on the platform copy branch, never production.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS email_msg_id text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS rfc_message_id text;
ALTER TABLE platform.intro_emails ADD COLUMN IF NOT EXISTS gmail_message_id text NOT NULL DEFAULT '';
ALTER TABLE platform.intro_emails ADD COLUMN IF NOT EXISTS gmail_thread_id text NOT NULL DEFAULT '';
