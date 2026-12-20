-- Persistent cache of amounts read from linked Quote and Tax Invoice files.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Does not touch platform.price_index, platform.quotes, or platform.invoices.

CREATE TABLE IF NOT EXISTS platform.document_amount_cache (
  file_id TEXT PRIMARY KEY,
  modified_time TEXT NOT NULL DEFAULT '',
  amount_inc TEXT NOT NULL DEFAULT '',
  amount_ex TEXT NOT NULL DEFAULT '',
  amount_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
