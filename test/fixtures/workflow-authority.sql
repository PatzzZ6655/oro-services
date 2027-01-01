-- PROOF FIXTURE ONLY. Not a deployable migration and not in db/migrations.
DO $guard$ BEGIN
 IF NOT ((current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND coalesce(current_setting('neon.branch_id',true),'')='' AND coalesce(current_setting('neon.project_id',true),'')='' AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE)
 THEN RAISE EXCEPTION 'workflow proof fixture requires isolated loopback database'; END IF;
END $guard$;
CREATE SCHEMA workflow_fixture;
CREATE TABLE workflow_fixture.case_state (
 org_id text NOT NULL, entity_id text NOT NULL, job_id text NOT NULL UNIQUE CHECK(job_id ~ '^[a-f0-9]{32}$'),
 phase text NOT NULL CHECK(phase IN ('legacy','prepared','active','hold')),
 authority_revision integer NOT NULL CHECK(authority_revision >= 0),
 case_revision integer NOT NULL CHECK(case_revision >= 0), facts jsonb NOT NULL,
 PRIMARY KEY(org_id,entity_id,job_id),
 CHECK ((facts->'identity'->>'orgId'=org_id AND facts->'identity'->>'legalEntityId'=entity_id AND facts->'identity'->>'jobId'=job_id AND (facts->>'revision')::integer=case_revision) IS TRUE)
);
CREATE TABLE workflow_fixture.alias (
 alias_id text PRIMARY KEY CHECK(alias_id ~ '^[a-f0-9]{32}$'), org_id text NOT NULL, entity_id text NOT NULL, job_id text NOT NULL,
 FOREIGN KEY(org_id,entity_id,job_id) REFERENCES workflow_fixture.case_state(org_id,entity_id,job_id), CHECK(alias_id<>job_id)
);
CREATE TABLE workflow_fixture.receipt (
 org_id text NOT NULL, entity_id text NOT NULL, job_id text NOT NULL, intent_id text NOT NULL,
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'), case_revision integer NOT NULL, visit_id text NOT NULL,
 PRIMARY KEY(org_id,entity_id,job_id,intent_id),
 FOREIGN KEY(org_id,entity_id,job_id) REFERENCES workflow_fixture.case_state(org_id,entity_id,job_id)
);
CREATE TABLE workflow_fixture.calendar_intent (
 org_id text NOT NULL,entity_id text NOT NULL,job_id text NOT NULL,intent_id text NOT NULL,
 visit_id text NOT NULL, visit_revision integer NOT NULL, action text NOT NULL CHECK(action IN ('reconcile_slot','remove_slot')),
 state text NOT NULL CHECK(state IN ('pending','claimed','uncertain','confirmed')),
 PRIMARY KEY(org_id,entity_id,job_id,intent_id),
 FOREIGN KEY(org_id,entity_id,job_id,intent_id) REFERENCES workflow_fixture.receipt(org_id,entity_id,job_id,intent_id)
);
CREATE FUNCTION workflow_fixture.immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'workflow immutable fixture history'; END $$;
CREATE TRIGGER fixture_alias_immutable BEFORE UPDATE OR DELETE ON workflow_fixture.alias FOR EACH ROW EXECUTE FUNCTION workflow_fixture.immutable_history();
CREATE TRIGGER fixture_receipt_immutable BEFORE UPDATE OR DELETE ON workflow_fixture.receipt FOR EACH ROW EXECUTE FUNCTION workflow_fixture.immutable_history();
CREATE TRIGGER fixture_alias_no_truncate BEFORE TRUNCATE ON workflow_fixture.alias FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.immutable_history();
CREATE TRIGGER fixture_receipt_no_truncate BEFORE TRUNCATE ON workflow_fixture.receipt FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.immutable_history();
CREATE TRIGGER fixture_case_no_truncate BEFORE TRUNCATE ON workflow_fixture.case_state FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.immutable_history();
CREATE FUNCTION workflow_fixture.case_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'workflow authority cannot be deleted'; END IF;
 IF (OLD.org_id,OLD.entity_id,OLD.job_id) IS DISTINCT FROM (NEW.org_id,NEW.entity_id,NEW.job_id) THEN RAISE EXCEPTION 'workflow authority identity immutable'; END IF;
 IF OLD.phase<>NEW.phase THEN
  IF NEW.authority_revision<>OLD.authority_revision+1 OR NEW.case_revision<>OLD.case_revision OR NEW.facts IS DISTINCT FROM OLD.facts
     OR NOT ((OLD.phase='legacy' AND NEW.phase='prepared') OR (OLD.phase='prepared' AND NEW.phase IN ('active','hold')) OR (OLD.phase='active' AND NEW.phase='hold') OR (OLD.phase='hold' AND NEW.phase='prepared'))
   THEN RAISE EXCEPTION 'workflow authority cannot fall back to legacy'; END IF;
 ELSIF NEW.authority_revision<>OLD.authority_revision OR OLD.phase<>'active' OR NEW.case_revision<>OLD.case_revision+1 THEN
  RAISE EXCEPTION 'workflow revision mismatch';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_case_guard BEFORE UPDATE OR DELETE ON workflow_fixture.case_state FOR EACH ROW EXECUTE FUNCTION workflow_fixture.case_guard();
-- Test-only fence on existing legacy tables in a disposable database.
-- It deliberately denies ALL old-table writes for protected jobs. Production
-- integration must instead establish the single real writer, separate DB role,
-- relation/alias and exact field-specific guards before admitting any job.
CREATE FUNCTION workflow_fixture.assert_legacy_unfenced(raw_id text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM workflow_fixture.case_state c
  WHERE c.phase<>'legacy' AND (c.job_id=lower(replace(raw_id,'-','')) OR EXISTS(
    SELECT 1 FROM workflow_fixture.alias a WHERE a.org_id=c.org_id AND a.entity_id=c.entity_id AND a.job_id=c.job_id AND a.alias_id=lower(replace(raw_id,'-','')))))
 THEN RAISE EXCEPTION 'legacy visit writer fenced'; END IF;
END $$;
CREATE FUNCTION workflow_fixture.guard_legacy_visit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
   IF EXISTS(SELECT 1 FROM workflow_fixture.case_state WHERE phase<>'legacy') THEN RAISE EXCEPTION 'legacy visit truncate fenced'; END IF;
   RETURN NULL;
 END IF;
 IF TG_OP IN ('UPDATE','DELETE') THEN PERFORM workflow_fixture.assert_legacy_unfenced(OLD.job_id); END IF;
 IF TG_OP IN ('INSERT','UPDATE') THEN PERFORM workflow_fixture.assert_legacy_unfenced(NEW.job_id); RETURN NEW; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER fixture_visit_fence BEFORE INSERT OR UPDATE OR DELETE ON platform.job_visits FOR EACH ROW EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_visit_truncate BEFORE TRUNCATE ON platform.job_visits FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_departure_fence BEFORE INSERT OR UPDATE OR DELETE ON platform.departures FOR EACH ROW EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_departure_truncate BEFORE TRUNCATE ON platform.departures FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_leave_fence BEFORE INSERT OR UPDATE OR DELETE ON platform.leaves FOR EACH ROW EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_leave_truncate BEFORE TRUNCATE ON platform.leaves FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_booking_fence BEFORE INSERT OR UPDATE OR DELETE ON platform.booking_cards FOR EACH ROW EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
CREATE TRIGGER fixture_booking_truncate BEFORE TRUNCATE ON platform.booking_cards FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.guard_legacy_visit();
-- Show that legacy scheduling fields cannot be written around the visit fence.
CREATE FUNCTION workflow_fixture.guard_legacy_job_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
   IF EXISTS(SELECT 1 FROM workflow_fixture.case_state WHERE phase<>'legacy') THEN RAISE EXCEPTION 'legacy job truncate fenced'; END IF;
   RETURN NULL;
 END IF;
 IF TG_OP='DELETE' THEN PERFORM workflow_fixture.assert_legacy_unfenced(OLD.notion_id); RETURN OLD; END IF;
 IF TG_OP='INSERT' THEN PERFORM workflow_fixture.assert_legacy_unfenced(NEW.notion_id); RETURN NEW; END IF;
 IF (OLD.notion_id,OLD.business,OLD.scheduled_at,OLD.completed_at,OLD.departed_at,OLD.status)
 IS DISTINCT FROM (NEW.notion_id,NEW.business,NEW.scheduled_at,NEW.completed_at,NEW.departed_at,NEW.status)
 THEN PERFORM workflow_fixture.assert_legacy_unfenced(OLD.notion_id); PERFORM workflow_fixture.assert_legacy_unfenced(NEW.notion_id); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_job_fence BEFORE INSERT OR UPDATE OR DELETE ON platform.jobs FOR EACH ROW EXECUTE FUNCTION workflow_fixture.guard_legacy_job_schedule();
CREATE TRIGGER fixture_job_truncate BEFORE TRUNCATE ON platform.jobs FOR EACH STATEMENT EXECUTE FUNCTION workflow_fixture.guard_legacy_job_schedule();
