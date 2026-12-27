-- A8 isolated mock terminal state. Additive only.
-- Never auto-run on production. This pull request does not apply it to Neon.
-- mock_delivered is a mock-transport terminal and is never production sent.

ALTER TABLE platform.email_outbox DROP CONSTRAINT IF EXISTS email_outbox_status_check;

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
    FROM pg_constraint
   WHERE conrelid = 'platform.email_outbox'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%status%queued%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE platform.email_outbox DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE platform.email_outbox
  ADD CONSTRAINT email_outbox_status_check
  CHECK (status IN ('queued', 'canceled', 'sending', 'sent', 'unknown', 'failed', 'mock_delivered'));
