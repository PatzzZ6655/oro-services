-- Tenant feedback. Apply only on br-soft-paper-a7pdzxfd (p0-platform-copy).
-- Additive. A missing reply is not a row, and nothing here emails or posts.

CREATE TABLE IF NOT EXISTS platform.feedback (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  stars integer NOT NULL,
  comment text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  quote_state text NOT NULL DEFAULT 'none',
  follow_state text NOT NULL DEFAULT 'none',
  address text NOT NULL DEFAULT '',
  token_hash text UNIQUE
);
