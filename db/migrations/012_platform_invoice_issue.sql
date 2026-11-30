-- Shadow issue rows. Apply only on br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Additive. Production migrators do not run this file.

ALTER TABLE platform.invoice_versions ADD COLUMN IF NOT EXISTS job_id text;
ALTER TABLE platform.invoice_versions ADD COLUMN IF NOT EXISTS bas_reported boolean NOT NULL DEFAULT false;
