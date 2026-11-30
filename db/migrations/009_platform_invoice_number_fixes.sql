-- Follow-up to 008. 008 is already applied on Neon branch br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Production migrators do not run this file. Additive only. Do not rewrite 008.

ALTER TABLE platform.invoice_versions
  ALTER COLUMN amount TYPE numeric(12,2) USING amount::numeric(12,2);

ALTER TABLE platform.invoice_audit
  ALTER COLUMN id SET DEFAULT gen_random_uuid()::text;

-- Separate counters. Pat decided on 30 Nov 2026: Emoro continues at 170, Emporo at 138.
-- A counter that has already moved past the seed is left where it is.
INSERT INTO platform.invoice_sequences (business, next_invoice, next_credit)
VALUES
  ('emoro', 170, 1),
  ('emporo', 138, 1)
ON CONFLICT (business) DO UPDATE
SET
  next_invoice = GREATEST(platform.invoice_sequences.next_invoice, EXCLUDED.next_invoice),
  next_credit = GREATEST(platform.invoice_sequences.next_credit, EXCLUDED.next_credit);
