-- 0–10 scores. Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Existing rows keep stars and leave score empty.

ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS score integer;
