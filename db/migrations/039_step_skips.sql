ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS intro_skipped_at timestamptz;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS sms_skipped_at timestamptz;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS book_skipped_at timestamptz;
