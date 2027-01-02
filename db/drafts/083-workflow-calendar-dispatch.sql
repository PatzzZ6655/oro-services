-- Isolated-only durable calendar dispatch descriptor. No production migration.
DO $$ BEGIN
 IF NOT ((current_database() ~ '^a2_[a-f0-9]{32}$'
  AND host(inet_server_addr()) IN ('127.0.0.1','::1')
  AND coalesce(current_setting('neon.branch_id',true),'')=''
  AND coalesce(current_setting('neon.project_id',true),'')=''
  AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE)
 OR current_setting('oro.workflow_calendar_dispatch_approved',true) IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'calendar dispatch requires approved isolated database'; END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='workflow_rel'
  AND table_name='calendar_intent' AND column_name='evidence_ref') THEN
  RAISE EXCEPTION 'calendar dispatch requires isolated 082';
 END IF;
END $$;
ALTER TABLE workflow_rel.calendar_intent
 ADD COLUMN dispatch_plan jsonb,
 ADD COLUMN dispatch_sha256 text;
ALTER TABLE workflow_rel.calendar_intent ADD CONSTRAINT wf_calendar_dispatch_shape CHECK (
 (dispatch_plan IS NULL AND dispatch_sha256 IS NULL)
 OR ((dispatch_plan IS NOT NULL AND dispatch_sha256 ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(dispatch_plan)='object' AND octet_length(dispatch_plan::text)<=4096
  AND dispatch_plan->>'orgId'=org_id AND dispatch_plan->>'legalEntityId'=business
  AND dispatch_plan->>'jobId'=job_id AND dispatch_plan->>'visitId'=visit_id
  AND dispatch_plan->>'intentId'=intent_id AND dispatch_plan->>'visitRevision'=visit_revision::text
  AND length(dispatch_plan->>'calendarId') BETWEEN 1 AND 256
  AND lower(dispatch_plan->>'calendarId')<>'primary'
  AND state IN ('claimed','uncertain','confirmed') AND claimed_by IS NOT NULL
  AND ((action='reconcile_slot' AND dispatch_plan->>'operation' IN ('insert','update')
       AND dispatch_plan->>'eventId' ~ '^[a-f0-9]{64}$'
       AND dispatch_plan->>'generationId'=dispatch_plan->>'eventId'
       AND jsonb_typeof(dispatch_plan->'slot')='object'
       AND dispatch_plan->'slot'->>'timeZone'='Australia/Melbourne')
   OR (action='remove_slot' AND dispatch_plan->>'operation'='delete'
       AND dispatch_plan->>'eventId' ~ '^[a-f0-9]{64}$'
       AND dispatch_plan->>'generationId'=dispatch_plan->>'eventId' AND dispatch_plan->'slot'='null'::jsonb)
   OR (action='remove_slot' AND dispatch_plan->>'operation'='none'
       AND dispatch_plan->'eventId'='null'::jsonb AND dispatch_plan->'generationId'='null'::jsonb AND dispatch_plan->'slot'='null'::jsonb))
  AND (state<>'confirmed' OR (action='reconcile_slot' AND provider_event_id=dispatch_plan->>'eventId')
       OR (action='remove_slot' AND provider_event_id IS NULL))) IS TRUE)
);
CREATE FUNCTION workflow_rel.calendar_dispatch_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'pending' OR NEW.claimed_by IS NOT NULL OR NEW.dispatch_plan IS NOT NULL OR NEW.dispatch_sha256 IS NOT NULL
     OR NEW.evidence_ref IS NOT NULL OR NEW.provider_event_id IS NOT NULL
  THEN RAISE EXCEPTION 'new calendar intent requires pending state'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' OR TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'calendar dispatch history is immutable'; END IF;
 IF (OLD.org_id,OLD.business,OLD.job_id,OLD.intent_id,OLD.visit_id,OLD.visit_revision,OLD.action)
    IS DISTINCT FROM (NEW.org_id,NEW.business,NEW.job_id,NEW.intent_id,NEW.visit_id,NEW.visit_revision,NEW.action)
 THEN RAISE EXCEPTION 'calendar intent identity is immutable'; END IF;
 IF OLD.dispatch_plan IS NOT NULL AND
  (OLD.dispatch_plan,OLD.dispatch_sha256,OLD.claimed_by,OLD.org_id,OLD.business,OLD.job_id,OLD.intent_id,OLD.visit_id,OLD.visit_revision,OLD.action)
  IS DISTINCT FROM
  (NEW.dispatch_plan,NEW.dispatch_sha256,NEW.claimed_by,NEW.org_id,NEW.business,NEW.job_id,NEW.intent_id,NEW.visit_id,NEW.visit_revision,NEW.action)
 THEN RAISE EXCEPTION 'calendar dispatch plan is immutable'; END IF;
 IF OLD.dispatch_plan IS NULL AND NEW.dispatch_plan IS NOT NULL AND
  NOT (OLD.state='pending' AND NEW.state='claimed') THEN RAISE EXCEPTION 'calendar dispatch plan must be reserved with claim'; END IF;
 IF OLD.state='pending' AND NEW.state='claimed' AND NEW.dispatch_plan IS NULL
 THEN RAISE EXCEPTION 'calendar claim requires immutable dispatch plan'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wf_calendar_dispatch_immutable BEFORE INSERT OR UPDATE OR DELETE ON workflow_rel.calendar_intent
 FOR EACH ROW EXECUTE FUNCTION workflow_rel.calendar_dispatch_immutable();

CREATE TRIGGER wf_calendar_dispatch_no_truncate BEFORE TRUNCATE ON workflow_rel.calendar_intent
 FOR EACH STATEMENT EXECUTE FUNCTION workflow_rel.calendar_dispatch_immutable();
