-- Phase 2A: online quotation links, email OTP challenges, and immutable acceptance audit.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- legal_entity_id / business stay the billing entity (emoro / emporo), decoupled from trade.
-- quote_links stores token_hash only. The URL token is never written in plaintext.
-- OTP codes are stored as salted HMAC hashes. Acceptance audit rows are insert-only.

CREATE TABLE IF NOT EXISTS platform.quote_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  quote_id text NOT NULL,
  job_id text,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'accepted', 'declined', 'withdrawn', 'expired')),
  recipient_email text NOT NULL DEFAULT '',
  recipient_name text NOT NULL DEFAULT '',
  expires_at timestamptz,
  withdrawn_at timestamptz,
  withdrawn_reason text NOT NULL DEFAULT '',
  snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot_hash text NOT NULL DEFAULT '',
  published_at timestamptz,
  accepted_at timestamptz,
  declined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business)
);

CREATE UNIQUE INDEX IF NOT EXISTS quote_links_token_hash
  ON platform.quote_links (token_hash);

CREATE INDEX IF NOT EXISTS quote_links_quote_id
  ON platform.quote_links (org_id, quote_id, created_at DESC);

CREATE INDEX IF NOT EXISTS quote_links_job_id
  ON platform.quote_links (job_id)
  WHERE job_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS quote_links_status
  ON platform.quote_links (status, expires_at);

CREATE TABLE IF NOT EXISTS platform.quote_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  quote_link_id uuid NOT NULL REFERENCES platform.quote_links (id),
  email text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  consumed_at timestamptz,
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business),
  CHECK (attempts >= 0),
  CHECK (max_attempts > 0)
);

CREATE INDEX IF NOT EXISTS quote_otp_challenges_link
  ON platform.quote_otp_challenges (quote_link_id, created_at DESC);

CREATE INDEX IF NOT EXISTS quote_otp_challenges_open
  ON platform.quote_otp_challenges (quote_link_id, email)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS platform.quote_acceptance_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  quote_link_id uuid NOT NULL REFERENCES platform.quote_links (id),
  action text NOT NULL CHECK (action IN ('accepted', 'declined', 'withdrawn')),
  signer_name text NOT NULL DEFAULT '',
  signer_email text NOT NULL DEFAULT '',
  po_number text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  otp_verified_at timestamptz,
  snapshot_hash text NOT NULL DEFAULT '',
  ip_hash text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business)
);

CREATE INDEX IF NOT EXISTS quote_acceptance_audit_link
  ON platform.quote_acceptance_audit (quote_link_id, created_at);
