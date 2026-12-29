-- HARD-DISABLED. This file is not an approved apply path.
-- Production and isolated 069 apply must use scripts/stage2cd-apply-069.mts only.
-- Executing this file must fail before any schema change.

DO $$
BEGIN
  RAISE EXCEPTION '069 raw SQL apply is disabled; use scripts/stage2cd-apply-069.mts';
END $$;
