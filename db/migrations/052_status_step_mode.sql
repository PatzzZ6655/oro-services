-- Backward status choices. Display only. Completion records stay.
-- Additive only. Do not apply on production br-dry-field-a79cq56f.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_step_mode text NOT NULL DEFAULT '';
