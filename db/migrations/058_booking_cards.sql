-- Phase 2B: unlisted tenant booking cards and immutable reschedule requests.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production br-dry-field-a79cq56f.
-- This file is never auto-run on production. This pull request does not apply it to Neon.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- legal_entity_id / business stay the billing entity (emoro / emporo), decoupled from trade.
-- booking_cards stores token_hash only. The URL token is never written in plaintext.
-- agency_company_name is the company only. A property manager's personal name is never stored here.
-- booking_reschedule_requests are insert-only except for staff review fields.

CREATE TABLE IF NOT EXISTS platform.booking_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text NOT NULL,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'reschedule_requested', 'rescheduled', 'completed', 'cancelled')),
  scheduled_start timestamptz NOT NULL,
  scheduled_end timestamptz NOT NULL,
  timezone text NOT NULL DEFAULT 'Australia/Melbourne',
  property_suburb text NOT NULL DEFAULT '',
  property_address text NOT NULL DEFAULT '',
  agency_company_name text NOT NULL DEFAULT '',
  tenant_first_name text NOT NULL DEFAULT '',
  tenant_email text NOT NULL DEFAULT '',
  pm_email text NOT NULL DEFAULT '',
  work_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  first_notification_sent_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business),
  CHECK (scheduled_end >= scheduled_start)
);

CREATE UNIQUE INDEX IF NOT EXISTS booking_cards_token_hash
  ON platform.booking_cards (token_hash);

CREATE INDEX IF NOT EXISTS booking_cards_job_id
  ON platform.booking_cards (org_id, job_id, created_at DESC);

CREATE INDEX IF NOT EXISTS booking_cards_status
  ON platform.booking_cards (status, scheduled_start);

CREATE TABLE IF NOT EXISTS platform.booking_reschedule_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL DEFAULT 'oro',
  legal_entity_id text NOT NULL CHECK (legal_entity_id IN ('emoro', 'emporo')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  booking_card_id uuid NOT NULL REFERENCES platform.booking_cards (id),
  requested_slots_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'superseded')),
  reviewed_by text NOT NULL DEFAULT '',
  reviewed_at timestamptz,
  decision_note text NOT NULL DEFAULT '',
  ip_hash text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (legal_entity_id = business)
);

CREATE INDEX IF NOT EXISTS booking_reschedule_requests_card
  ON platform.booking_reschedule_requests (booking_card_id, created_at DESC);

CREATE INDEX IF NOT EXISTS booking_reschedule_requests_pending
  ON platform.booking_reschedule_requests (booking_card_id)
  WHERE status = 'pending';
