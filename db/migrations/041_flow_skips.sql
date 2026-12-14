ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS depart_skipped_at timestamptz;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS photo_skipped_at timestamptz;
