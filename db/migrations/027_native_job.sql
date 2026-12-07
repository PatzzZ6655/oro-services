-- Native new-job columns. Additive only. Apply on the platform copy branch, never production.
-- Production migrators do not run this file.

ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS work_order_number text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS native_source text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS company text;
