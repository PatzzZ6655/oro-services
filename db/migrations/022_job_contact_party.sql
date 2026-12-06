-- Additive. Run only on Neon branch p0-platform-copy (br-soft-paper-a7pdzxfd).
-- Never run this on production br-dry-field-a79cq56f.
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS contact_party text NOT NULL DEFAULT 'tenant';
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS emergency boolean NOT NULL DEFAULT false;
