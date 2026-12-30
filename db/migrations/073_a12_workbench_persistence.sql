-- A12 successor to unapplied 060. Preserve 060 source unchanged. Apply only
-- to the explicitly approved working branch after 072, in one transaction.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='072_a11b_formal_quote_pdf.sql') THEN RAISE EXCEPTION 'A12 requires registered 072'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['workbench_sync_cursors','workbench_evidence_events','workbench_review_items','workbench_a12_state','workbench_calendar_events','workbench_slack_parity']) AS x(name) WHERE to_regclass('platform.'||name) IS NOT NULL) THEN
   RAISE EXCEPTION 'A12 schema already or partially exists; reconcile first';
 END IF;
END $$;

CREATE TABLE platform.workbench_a12_state (
 org_id text PRIMARY KEY,
 revision bigint NOT NULL CHECK(revision>=0) DEFAULT 0,
 jobs_json jsonb NOT NULL CHECK(jsonb_typeof(jobs_json)='array') DEFAULT '[]',
 activity_json jsonb NOT NULL CHECK(jsonb_typeof(activity_json)='array') DEFAULT '[]',
 health_json jsonb NOT NULL CHECK(jsonb_typeof(health_json)='object') DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform.workbench_sync_cursors (
 org_id text NOT NULL REFERENCES platform.workbench_a12_state(org_id),
 source text NOT NULL CHECK(source IN ('gmail','calendar','platform')),
 business text NOT NULL CHECK(business IN ('emoro','emporo')),
 window_start timestamptz,window_end timestamptz,
 cursor_token text NOT NULL DEFAULT '',
 last_success_at timestamptz,
 last_error text NOT NULL DEFAULT '',
 status text NOT NULL CHECK(status IN ('healthy','stale','error')),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,source,business)
);
CREATE TABLE platform.workbench_evidence_events (
 org_id text NOT NULL REFERENCES platform.workbench_a12_state(org_id),
 source text NOT NULL CHECK(source IN ('gmail','calendar','platform')),
 business text NOT NULL CHECK(business IN ('emoro','emporo')),
 external_id text NOT NULL,
 thread_id text NOT NULL DEFAULT '',
 matched_job_id text,
 match_status text NOT NULL CHECK(match_status IN ('matched','ambiguous_manual','unmatched')),
 occurred_at timestamptz NOT NULL,
 payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
 payload_hash text NOT NULL CHECK(payload_hash~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,source,business,external_id)
);
CREATE INDEX a12_evidence_job ON platform.workbench_evidence_events(org_id,business,matched_job_id,occurred_at DESC);
CREATE TABLE platform.workbench_calendar_events (
 org_id text NOT NULL REFERENCES platform.workbench_a12_state(org_id),
 business text NOT NULL CHECK(business IN ('emoro','emporo')),
 event_id text NOT NULL,
 state text NOT NULL CHECK(state IN ('confirmed','tentative','cancelled','unverified')),
 payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,business,event_id)
);
CREATE TABLE platform.workbench_review_items (
 org_id text NOT NULL REFERENCES platform.workbench_a12_state(org_id),
 legal_entity_id text NOT NULL CHECK(legal_entity_id IN ('emoro','emporo')),
 business text NOT NULL CHECK(business=legal_entity_id),
 idempotency_key text NOT NULL,
 job_id text,
 kind text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','approved','dismissed')),
 priority text NOT NULL CHECK(priority IN ('urgent','normal')),
 evidence_snapshot_hash text NOT NULL,
 payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,business,idempotency_key)
);
CREATE INDEX a12_review_queue ON platform.workbench_review_items(org_id,business,active,status,priority,created_at DESC);
CREATE TABLE platform.workbench_slack_parity (
 org_id text NOT NULL REFERENCES platform.workbench_a12_state(org_id),
 checked_at timestamptz NOT NULL,
 sample_day date NOT NULL,
 evidence_hash text NOT NULL CHECK(evidence_hash~'^[a-f0-9]{64}$'),
 result_json jsonb NOT NULL CHECK(jsonb_typeof(result_json)='object'),
 PRIMARY KEY(org_id,checked_at),
 UNIQUE(org_id,evidence_hash)
);
-- No automatic outgoing action, no official job/status/booking mutation.
CREATE FUNCTION platform.a12_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 RAISE EXCEPTION 'A12 evidence/history cannot be deleted' USING ERRCODE='23514';
END $$;
CREATE TRIGGER a12_evidence_no_delete BEFORE DELETE ON platform.workbench_evidence_events FOR EACH ROW EXECUTE FUNCTION platform.a12_no_delete();
CREATE TRIGGER a12_evidence_no_truncate BEFORE TRUNCATE ON platform.workbench_evidence_events FOR EACH STATEMENT EXECUTE FUNCTION platform.a12_no_delete();
CREATE TRIGGER a12_review_no_delete BEFORE DELETE ON platform.workbench_review_items FOR EACH ROW EXECUTE FUNCTION platform.a12_no_delete();
CREATE TRIGGER a12_review_no_truncate BEFORE TRUNCATE ON platform.workbench_review_items FOR EACH STATEMENT EXECUTE FUNCTION platform.a12_no_delete();
CREATE TRIGGER a12_parity_immutable BEFORE UPDATE OR DELETE ON platform.workbench_slack_parity FOR EACH ROW EXECUTE FUNCTION platform.a12_no_delete();
CREATE TRIGGER a12_parity_no_truncate BEFORE TRUNCATE ON platform.workbench_slack_parity FOR EACH STATEMENT EXECUTE FUNCTION platform.a12_no_delete();
