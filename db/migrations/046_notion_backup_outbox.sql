-- One-way Neon to Notion backup queue.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Does not touch platform.price_index or platform.price_reference_stats.

CREATE TABLE IF NOT EXISTS platform.notion_backup_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('job', 'contact', 'quote', 'invoice', 'visit')),
  business text NOT NULL DEFAULT '',
  notion_id text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'skipped', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  backed_up_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS notion_backup_outbox_key
  ON platform.notion_backup_outbox (idempotency_key);

CREATE INDEX IF NOT EXISTS notion_backup_outbox_pending
  ON platform.notion_backup_outbox (status, created_at);
