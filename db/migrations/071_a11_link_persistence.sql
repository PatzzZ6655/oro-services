-- A11 additive persistence baseline after 070. 057 and 058 remain unchanged and
-- were never applied on the ORO working branch. Use this self-contained migration
-- only after independently confirming the exact pre-071 ledger and absent tables.
-- No production execution is authorized by this file.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['quote_links','quote_otp_challenges',
    'quote_acceptance_audit','booking_cards','booking_reschedule_requests']) AS t(name)
    WHERE to_regclass('platform.'||t.name) IS NOT NULL) THEN
    RAISE EXCEPTION 'A11 tables already exist or are partially present; reconcile first';
  END IF;
END $$;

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

ALTER TABLE platform.booking_cards ADD COLUMN first_notification_planned_at timestamptz;

-- Child rows cannot cross SaaS organization or billing entity boundaries.
ALTER TABLE platform.quote_links ADD CONSTRAINT a11_quote_parent_identity UNIQUE (id,org_id,legal_entity_id,business);
ALTER TABLE platform.booking_cards ADD CONSTRAINT a11_booking_parent_identity UNIQUE (id,org_id,legal_entity_id,business);
ALTER TABLE platform.quote_otp_challenges ADD CONSTRAINT a11_otp_parent_identity
  FOREIGN KEY (quote_link_id,org_id,legal_entity_id,business) REFERENCES platform.quote_links(id,org_id,legal_entity_id,business);
ALTER TABLE platform.quote_acceptance_audit ADD CONSTRAINT a11_audit_parent_identity
  FOREIGN KEY (quote_link_id,org_id,legal_entity_id,business) REFERENCES platform.quote_links(id,org_id,legal_entity_id,business);
ALTER TABLE platform.booking_reschedule_requests ADD CONSTRAINT a11_request_parent_identity
  FOREIGN KEY (booking_card_id,org_id,legal_entity_id,business) REFERENCES platform.booking_cards(id,org_id,legal_entity_id,business);

-- Only one open verification challenge and one terminal decision per link.
ALTER TABLE platform.quote_links ADD CONSTRAINT a11_quote_hash_shape CHECK (token_hash ~ '^[a-f0-9]{64}$' AND snapshot_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE platform.quote_otp_challenges ADD CONSTRAINT a11_otp_hash_shape CHECK (code_hash ~ '^[a-f0-9]{32}:[a-f0-9]{64}$');
ALTER TABLE platform.booking_cards ADD CONSTRAINT a11_booking_hash_shape CHECK (token_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE platform.booking_reschedule_requests ADD CONSTRAINT a11_slots_shape CHECK (jsonb_typeof(requested_slots_json)='array' AND jsonb_array_length(requested_slots_json) BETWEEN 1 AND 3);
CREATE UNIQUE INDEX a11_quote_one_active ON platform.quote_links(org_id,business,quote_id)
  WHERE status IN ('draft','published');
CREATE UNIQUE INDEX a11_otp_one_open ON platform.quote_otp_challenges(quote_link_id,email)
  WHERE consumed_at IS NULL;
CREATE UNIQUE INDEX a11_audit_one_decision ON platform.quote_acceptance_audit(quote_link_id);
CREATE UNIQUE INDEX a11_booking_one_active_slot ON platform.booking_cards(org_id,business,job_id,scheduled_start,scheduled_end)
  WHERE status IN ('confirmed','reschedule_requested','rescheduled');
CREATE UNIQUE INDEX a11_booking_one_pending ON platform.booking_reschedule_requests(booking_card_id)
  WHERE status='pending';

CREATE FUNCTION platform.a11_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A11 evidence is append-only' USING ERRCODE='23514';
END $$;
CREATE TRIGGER a11_quote_audit_immutable BEFORE UPDATE OR DELETE ON platform.quote_acceptance_audit
  FOR EACH ROW EXECUTE FUNCTION platform.a11_append_only();
CREATE TRIGGER a11_quote_audit_no_truncate BEFORE TRUNCATE ON platform.quote_acceptance_audit
  FOR EACH STATEMENT EXECUTE FUNCTION platform.a11_append_only();
CREATE TRIGGER a11_request_no_delete BEFORE DELETE ON platform.booking_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION platform.a11_append_only();
CREATE TRIGGER a11_request_no_truncate BEFORE TRUNCATE ON platform.booking_reschedule_requests
  FOR EACH STATEMENT EXECUTE FUNCTION platform.a11_append_only();

CREATE FUNCTION platform.a11_quote_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'A11 quote identity cannot be deleted' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.org_id,NEW.legal_entity_id,NEW.business,NEW.quote_id,NEW.job_id,NEW.token_hash,
      NEW.recipient_email,NEW.recipient_name,NEW.created_at) IS DISTINCT FROM
     (OLD.id,OLD.org_id,OLD.legal_entity_id,OLD.business,OLD.quote_id,OLD.job_id,OLD.token_hash,
      OLD.recipient_email,OLD.recipient_name,OLD.created_at) THEN
    RAISE EXCEPTION 'A11 quote identity is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status<>'draft' AND (NEW.snapshot_json,NEW.snapshot_hash,NEW.expires_at,NEW.published_at)
    IS DISTINCT FROM (OLD.snapshot_json,OLD.snapshot_hash,OLD.expires_at,OLD.published_at) THEN
    RAISE EXCEPTION 'A11 published quote snapshot is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN ('accepted','declined','withdrawn','expired') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'A11 quote decision is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status<>OLD.status AND NOT ((OLD.status='draft' AND NEW.status='published') OR
     (OLD.status='published' AND NEW.status IN ('accepted','declined','withdrawn','expired'))) THEN
    RAISE EXCEPTION 'A11 invalid quote transition' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('accepted','declined') AND OLD.status='published' AND
     (OLD.expires_at IS NULL OR OLD.expires_at<=clock_timestamp()) THEN
    RAISE EXCEPTION 'A11 expired quote cannot be decided' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_quote_identity_guard BEFORE UPDATE OR DELETE ON platform.quote_links
  FOR EACH ROW EXECUTE FUNCTION platform.a11_quote_immutable();

CREATE FUNCTION platform.a11_otp_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'A11 OTP evidence cannot be deleted' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.org_id,NEW.legal_entity_id,NEW.business,NEW.quote_link_id,NEW.email,NEW.code_hash,
      NEW.expires_at,NEW.max_attempts,NEW.last_sent_at,NEW.created_at) IS DISTINCT FROM
     (OLD.id,OLD.org_id,OLD.legal_entity_id,OLD.business,OLD.quote_link_id,OLD.email,OLD.code_hash,
      OLD.expires_at,OLD.max_attempts,OLD.last_sent_at,OLD.created_at)
     OR NEW.attempts<OLD.attempts OR NEW.attempts>NEW.max_attempts
     OR (OLD.consumed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'A11 OTP evidence cannot be rewritten' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_otp_guard BEFORE UPDATE OR DELETE ON platform.quote_otp_challenges
  FOR EACH ROW EXECUTE FUNCTION platform.a11_otp_guard();

CREATE FUNCTION platform.a11_otp_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q platform.quote_links%ROWTYPE;
BEGIN
  SELECT * INTO STRICT q FROM platform.quote_links WHERE id=NEW.quote_link_id;
  IF q.status<>'published' OR q.recipient_email<>NEW.email OR q.expires_at<=clock_timestamp() OR NEW.consumed_at IS NOT NULL OR NEW.attempts<>0 THEN
    RAISE EXCEPTION 'A11 invalid OTP binding' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_otp_insert_guard BEFORE INSERT ON platform.quote_otp_challenges
  FOR EACH ROW EXECUTE FUNCTION platform.a11_otp_insert_guard();

CREATE FUNCTION platform.a11_audit_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q platform.quote_links%ROWTYPE;
BEGIN
  SELECT * INTO STRICT q FROM platform.quote_links WHERE id=NEW.quote_link_id;
  IF NEW.action<>q.status OR NEW.snapshot_hash<>q.snapshot_hash OR
    (NEW.action IN ('accepted','declined') AND
      (NEW.otp_verified_at IS NULL OR NEW.signer_email<>q.recipient_email OR btrim(NEW.signer_name)='' OR NOT EXISTS (
        SELECT 1 FROM platform.quote_otp_challenges otp
        WHERE otp.quote_link_id=q.id AND otp.email=q.recipient_email
          AND otp.consumed_at=NEW.otp_verified_at AND otp.expires_at>NEW.otp_verified_at
          AND otp.attempts<otp.max_attempts))) THEN
    RAISE EXCEPTION 'A11 audit does not match the quote decision' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_audit_insert_guard BEFORE INSERT ON platform.quote_acceptance_audit
  FOR EACH ROW EXECUTE FUNCTION platform.a11_audit_insert_guard();

CREATE FUNCTION platform.a11_quote_terminal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual_status text; actual_hash text; n integer;
BEGIN
  SELECT status,snapshot_hash INTO STRICT actual_status,actual_hash FROM platform.quote_links WHERE id=NEW.id;
  IF actual_status IN ('accepted','declined','withdrawn') THEN
    SELECT count(*) INTO n FROM platform.quote_acceptance_audit WHERE quote_link_id=NEW.id AND action=actual_status AND snapshot_hash=actual_hash;
    IF n<>1 THEN RAISE EXCEPTION 'A11 terminal quote requires its audit in the same transaction' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER a11_quote_terminal_audit AFTER INSERT OR UPDATE ON platform.quote_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.a11_quote_terminal_audit();

CREATE FUNCTION platform.a11_booking_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'A11 booking identity cannot be deleted' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.org_id,NEW.legal_entity_id,NEW.business,NEW.job_id,NEW.token_hash,NEW.created_at)
     IS DISTINCT FROM (OLD.id,OLD.org_id,OLD.legal_entity_id,OLD.business,OLD.job_id,OLD.token_hash,OLD.created_at)
     OR (OLD.first_notification_sent_at IS NOT NULL AND NEW.first_notification_sent_at IS DISTINCT FROM OLD.first_notification_sent_at)
     OR (OLD.first_notification_planned_at IS NOT NULL AND NEW.first_notification_planned_at IS DISTINCT FROM OLD.first_notification_planned_at)
     OR (OLD.revoked_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'A11 booking identity is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='cancelled' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'A11 cancelled booking cannot change' USING ERRCODE='23514';
  END IF;
  IF OLD.status='completed' AND NEW.status NOT IN ('completed','cancelled') THEN
    RAISE EXCEPTION 'A11 completed booking cannot reopen' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_booking_identity_guard BEFORE UPDATE OR DELETE ON platform.booking_cards
  FOR EACH ROW EXECUTE FUNCTION platform.a11_booking_identity_guard();

CREATE FUNCTION platform.a11_request_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id,NEW.org_id,NEW.legal_entity_id,NEW.business,NEW.booking_card_id,NEW.requested_slots_json,
      NEW.reason,NEW.ip_hash,NEW.user_agent,NEW.created_at) IS DISTINCT FROM
     (OLD.id,OLD.org_id,OLD.legal_entity_id,OLD.business,OLD.booking_card_id,OLD.requested_slots_json,
      OLD.reason,OLD.ip_hash,OLD.user_agent,OLD.created_at) THEN
    RAISE EXCEPTION 'A11 original reschedule request is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW IS DISTINCT FROM OLD AND
    (OLD.status<>'pending' OR NEW.status NOT IN ('approved','declined','superseded') OR NEW.reviewed_at IS NULL OR btrim(NEW.reviewed_by)='') THEN
    RAISE EXCEPTION 'A11 invalid or anonymous reschedule review' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11_request_evidence_guard BEFORE UPDATE ON platform.booking_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION platform.a11_request_evidence_guard();

CREATE FUNCTION platform.a11_pending_booking_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE card_id uuid; actual_status text; n integer;
BEGIN
  IF TG_TABLE_NAME='booking_cards' THEN card_id=NEW.id; ELSE card_id=NEW.booking_card_id; END IF;
  SELECT status INTO STRICT actual_status FROM platform.booking_cards WHERE id=card_id;
  SELECT count(*) INTO n FROM platform.booking_reschedule_requests WHERE booking_card_id=card_id AND status='pending';
  IF (actual_status='reschedule_requested' AND n<>1) OR (actual_status<>'reschedule_requested' AND n<>0) THEN
    RAISE EXCEPTION 'A11 pending booking state must commit atomically' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER a11_booking_pending_consistency AFTER INSERT OR UPDATE ON platform.booking_cards
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.a11_pending_booking_consistency();
CREATE CONSTRAINT TRIGGER a11_request_pending_consistency AFTER INSERT OR UPDATE ON platform.booking_reschedule_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.a11_pending_booking_consistency();
