-- Display cache for amounts read from quote and invoice files.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- Does not write Notion records.

CREATE TABLE IF NOT EXISTS platform.document_amount_cache (
  file_id text PRIMARY KEY,
  modified_time text NOT NULL DEFAULT '',
  amount_inc text NOT NULL DEFAULT '',
  amount_ex text NOT NULL DEFAULT '',
  amount_note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
