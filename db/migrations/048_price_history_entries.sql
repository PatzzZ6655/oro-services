-- Online Price History Index rows for quote and invoice reference.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Does not alter migration 025's platform.price_index or migration 045's platform.price_reference_stats.

CREATE TABLE IF NOT EXISTS platform.price_history_entries (
  entry_key TEXT PRIMARY KEY,
  business TEXT NOT NULL CHECK (business IN ('emoro', 'emporo', 'other')),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('invoice', 'quote', 'email_quote', 'other_company')),
  doc_number TEXT NOT NULL DEFAULT '',
  doc_date DATE,
  address TEXT NOT NULL DEFAULT '',
  trade TEXT NOT NULL DEFAULT '',
  work_type TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  amount_ex_gst NUMERIC(12,2),
  amount_inc_gst NUMERIC(12,2),
  in_stats BOOLEAN NOT NULL DEFAULT true,
  needs_check BOOLEAN NOT NULL DEFAULT false,
  doc_url TEXT NOT NULL DEFAULT '',
  pdf_url TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS price_history_entries_trade_work_type
  ON platform.price_history_entries (trade, work_type);
CREATE INDEX IF NOT EXISTS price_history_entries_work_type_stats
  ON platform.price_history_entries (work_type, business) WHERE in_stats;
CREATE INDEX IF NOT EXISTS price_history_entries_business_date
  ON platform.price_history_entries (business, doc_date DESC);
CREATE INDEX IF NOT EXISTS price_history_entries_source_kind
  ON platform.price_history_entries (source_kind);
CREATE INDEX IF NOT EXISTS price_history_entries_doc_number
  ON platform.price_history_entries (doc_number);
