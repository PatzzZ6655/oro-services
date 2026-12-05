-- Separate job times. Calendar does not write these back. Additive only.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_collect_date text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_collect_time text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_collect_event_id text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_return_date text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_return_time text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS key_return_event_id text NOT NULL DEFAULT '';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS waiting_event_id text NOT NULL DEFAULT '';
