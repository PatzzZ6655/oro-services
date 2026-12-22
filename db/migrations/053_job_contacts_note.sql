-- Job-scoped note for a temporary contact (role = 'other'), such as "Tenant's friend" / "代开门".
-- Additive only. Do not apply on production br-dry-field-a79cq56f.

ALTER TABLE platform.job_contacts ADD COLUMN IF NOT EXISTS note text;
