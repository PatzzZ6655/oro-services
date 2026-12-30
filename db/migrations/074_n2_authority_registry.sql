-- N2 additive authority registry + durable reminder review evidence.
-- This file is NOT in the scheduled applyPlatformMigrations list.
-- Apply only in a separately authorized single transaction after 073, with
-- verified fresh backup and runtime fence. No existing job is changed here.
DO $$ BEGIN
 IF current_setting('oro.n2_apply_approved',true) IS DISTINCT FROM '1' THEN
   RAISE EXCEPTION 'N2 migration requires explicit transactional admission';
 END IF;
 IF NOT (
   (current_database()='neondb'
     AND current_setting('neon.project_id',true)='holy-heart-67062063'
     AND current_setting('neon.branch_id',true)='br-soft-paper-a7pdzxfd'
     AND current_setting('neon.endpoint_id',true)='ep-floral-hill-a7fyjkwf') IS TRUE
   OR (current_database() ~ '^a2_[a-f0-9]{32}$'
     AND host(inet_server_addr()) IN ('127.0.0.1','::1')
     AND COALESCE(current_setting('neon.branch_id',true),'')=''
     AND COALESCE(current_setting('neon.project_id',true),'')=''
     AND COALESCE(current_setting('neon.endpoint_id',true),'')='') IS TRUE
 ) THEN RAISE EXCEPTION 'N2 migration target is not approved'; END IF;
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations
               WHERE migration_id='073_a12_workbench_persistence.sql'
                 AND checksum='c17f4b473613a224927e15dda061f7d8d6ef009bf3b79972af8bafd89dcb8b53') THEN
   RAISE EXCEPTION 'N2 requires the exact registered 073 migration';
 END IF;
 IF EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id ~ '^[0-9]+_n2_authority_registry[.]sql$') THEN
   RAISE EXCEPTION 'N2 authority was already registered; reconcile first';
 END IF;
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['job_source_authority','job_source_alias','job_source_authority_audit','job_calendar_historical_holds','job_source_automation_holds']) AS t(name) WHERE to_regclass('platform.'||name) IS NOT NULL) THEN
   RAISE EXCEPTION 'N2 schema already or partially exists; reconcile first';
 END IF;
END $$;

CREATE TABLE platform.job_source_authority (
  job_id text PRIMARY KEY CHECK(job_id ~ '^[0-9a-f]{32}$'),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  phase text NOT NULL CHECK(phase IN ('prepared','hold','promoted')),
  revision integer NOT NULL CHECK(revision>0),
  evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$'),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,business)
);
CREATE TABLE platform.job_source_alias (
  alias_id text PRIMARY KEY CHECK(alias_id ~ '^[0-9a-f]{32}$'),
  job_id text NOT NULL,
  business text NOT NULL,
  FOREIGN KEY(job_id,business) REFERENCES platform.job_source_authority(job_id,business),
  CHECK(alias_id<>job_id)
);
CREATE TABLE platform.job_source_authority_audit (
  job_id text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  from_phase text,
  to_phase text NOT NULL CHECK(to_phase IN ('prepared','hold','promoted')),
  evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$'),
  approval_ref text NOT NULL CHECK(length(trim(approval_ref))>0),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(job_id,revision),
  FOREIGN KEY(job_id,business) REFERENCES platform.job_source_authority(job_id,business)
);
CREATE FUNCTION platform.n2_protect_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'N2 authority delete prohibited'; END IF;
 IF OLD.job_id<>NEW.job_id OR OLD.business<>NEW.business OR NEW.revision<>OLD.revision+1 OR
    NOT ((OLD.phase='prepared' AND NEW.phase IN ('hold','promoted')) OR (OLD.phase='hold' AND NEW.phase='prepared'))
 THEN RAISE EXCEPTION 'N2 invalid authority transition'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER n2_protect_authority BEFORE UPDATE OR DELETE ON platform.job_source_authority FOR EACH ROW EXECUTE FUNCTION platform.n2_protect_authority();
CREATE FUNCTION platform.n2_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'N2 immutable alias/audit'; END $$;
CREATE TRIGGER n2_immutable_alias BEFORE UPDATE OR DELETE ON platform.job_source_alias FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_immutable_audit BEFORE UPDATE OR DELETE ON platform.job_source_authority_audit FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
-- Archival event provenance is durable and independent of the authority phase.
-- Until rescheduling is separately implemented and approved, held jobs cannot
-- mutate appointments, even while their job data remains in legacy mode.
CREATE TABLE platform.job_calendar_historical_holds (
 job_id text PRIMARY KEY CHECK(job_id ~ '^[0-9a-f]{32}$'),
 original_business text NOT NULL CHECK(original_business IN ('emoro','emporo')),
 current_business text NOT NULL CHECK(current_business IN ('emoro','emporo') AND current_business<>original_business),
 event_id text NOT NULL UNIQUE CHECK(length(trim(event_id))>0),
 ended_at timestamptz NOT NULL,
 attendee_count integer NOT NULL CHECK(attendee_count=0),
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TRIGGER n2_immutable_historical_event BEFORE UPDATE OR DELETE ON platform.job_calendar_historical_holds FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();

-- The durable registry latch and review evidence must not disappear by TRUNCATE.
CREATE TRIGGER n2_authority_no_truncate BEFORE TRUNCATE ON platform.job_source_authority FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_alias_no_truncate BEFORE TRUNCATE ON platform.job_source_alias FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_audit_no_truncate BEFORE TRUNCATE ON platform.job_source_authority_audit FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_historical_no_truncate BEFORE TRUNCATE ON platform.job_calendar_historical_holds FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();

CREATE TABLE platform.job_source_automation_holds (
  hold_key text PRIMARY KEY CHECK(hold_key ~ '^[a-f0-9]{64}$'),
  job_id text NOT NULL CHECK(job_id ~ '^[a-f0-9]{32}$'),
  source_job_id text NOT NULL CHECK(source_job_id ~ '^[a-f0-9]{32}$'),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  authority_revision integer NOT NULL CHECK(authority_revision>=0),
  authority_evidence_sha256 text NOT NULL CHECK(authority_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  flow text NOT NULL CHECK(flow IN ('intro','completion','pm-review','low-score','chase','pre-visit','keys','quote-approved','depart-reminder','missed-steps','intro-bounce','feedback','warranty-reminder','invoice-reminder')),
  source_event_sha256 text NOT NULL CHECK(source_event_sha256 ~ '^[a-f0-9]{64}$'),
  due_at timestamptz,
  first_observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX n2_hold_job ON platform.job_source_automation_holds (business, job_id, first_observed_at DESC);
CREATE INDEX n2_hold_review ON platform.job_source_automation_holds (first_observed_at DESC, hold_key);
-- No acknowledgement or automatic replay semantics. Evidence cannot be erased.
CREATE TRIGGER n2_holds_immutable BEFORE UPDATE OR DELETE ON platform.job_source_automation_holds
 FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_holds_no_truncate BEFORE TRUNCATE ON platform.job_source_automation_holds
 FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();

-- The separately approved apply wrapper registers the SHA-256 of this exact file in the SAME transaction.
