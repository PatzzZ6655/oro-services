-- Columns the shadow compare needs. Production migrators do not run this file.
-- Apply it on Neon branch br-soft-paper-a7pdzxfd. Additive only.

ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS reminder_send boolean NOT NULL DEFAULT false;
ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS pm_email text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS intro_email_status text;
