-- Customer office address for the own database. Additive only.
-- Apply on the platform copy branch br-soft-paper-a7pdzxfd, never production.

ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS office_address text;
