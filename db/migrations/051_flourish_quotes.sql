-- Flourish quotes stay out of platform.quotes and the Emoro EMB_Q_ sequence.
-- Additive only. Do not apply on production br-dry-field-a79cq56f.
-- The real sequence starts at 01134. Test quotes use a separate counter.

CREATE TABLE IF NOT EXISTS platform.flourish_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_number text NOT NULL UNIQUE,
  job_id text NOT NULL,
  business text NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Quote Created',
  issue_date text NOT NULL DEFAULT '',
  amount_ex_gst text NOT NULL DEFAULT '',
  doc_id text NOT NULL DEFAULT '',
  doc_url text NOT NULL DEFAULT '',
  notion_page_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_flourish_quotes_job
  ON platform.flourish_quotes (job_id);

CREATE TABLE IF NOT EXISTS platform.flourish_quote_sequence (
  key text PRIMARY KEY,
  next integer NOT NULL
);

INSERT INTO platform.flourish_quote_sequence (key, next)
VALUES ('real', 1134), ('test', 1)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE platform.notion_backup_outbox DROP CONSTRAINT IF EXISTS notion_backup_outbox_kind_check;
ALTER TABLE platform.notion_backup_outbox
  ADD CONSTRAINT notion_backup_outbox_kind_check
  CHECK (kind IN ('job', 'contact', 'quote', 'invoice', 'visit', 'warranty', 'flourish'));
