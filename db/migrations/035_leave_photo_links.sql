-- Drive links for photos taken on Leave. Additive only.
-- Apply on the platform copy branch br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.

ALTER TABLE platform.leaves ADD COLUMN IF NOT EXISTS photo_links text NOT NULL DEFAULT '';
