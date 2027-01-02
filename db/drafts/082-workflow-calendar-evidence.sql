-- Isolated-only evidence candidate. Not a production migration or provider worker.
DO $$ BEGIN
 IF NOT ((current_database() ~ '^a2_[a-f0-9]{32}$'
  AND host(inet_server_addr()) IN ('127.0.0.1','::1')
  AND coalesce(current_setting('neon.branch_id',true),'')=''
  AND coalesce(current_setting('neon.project_id',true),'')=''
  AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE)
  OR current_setting('oro.workflow_calendar_evidence_approved',true) IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'workflow calendar evidence requires approved isolated database'; END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='workflow_rel'
  AND table_name='calendar_intent' AND column_name='claimed_by') THEN
  RAISE EXCEPTION 'workflow calendar evidence requires isolated 079';
 END IF;
END $$;
ALTER TABLE workflow_rel.calendar_intent
 ADD COLUMN evidence_ref text,
 ADD COLUMN provider_event_id text;
ALTER TABLE workflow_rel.calendar_intent
 ADD CONSTRAINT wf_calendar_evidence_shape CHECK (
   (evidence_ref IS NULL AND provider_event_id IS NULL AND (state<>'confirmed' OR claimed_by IS NULL))
   OR (state='confirmed' AND claimed_by IS NOT NULL
       AND evidence_ref IS NOT NULL AND length(evidence_ref) BETWEEN 1 AND 256 AND evidence_ref ~ '^[A-Za-z0-9_.:@-]+$'
       AND (provider_event_id IS NULL OR (length(provider_event_id) BETWEEN 1 AND 256 AND provider_event_id ~ '^[A-Za-z0-9_.:@-]+$'))
       AND (action='remove_slot' OR provider_event_id IS NOT NULL))
 );
CREATE FUNCTION workflow_rel.calendar_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.state='confirmed' AND
    (OLD.state,OLD.claimed_by,OLD.evidence_ref,OLD.provider_event_id)
    IS DISTINCT FROM (NEW.state,NEW.claimed_by,NEW.evidence_ref,NEW.provider_event_id)
 THEN RAISE EXCEPTION 'confirmed calendar evidence is immutable'; END IF;
 IF OLD.state='pending' AND NEW.state NOT IN ('pending','claimed') THEN
  RAISE EXCEPTION 'calendar intent must be claimed before resolution'; END IF;
 IF OLD.state IN ('claimed','uncertain') AND
    (OLD.claimed_by IS DISTINCT FROM NEW.claimed_by OR NEW.state='pending' OR (OLD.state='uncertain' AND NEW.state='claimed'))
 THEN RAISE EXCEPTION 'claimed calendar intent cannot be replayed'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wf_calendar_evidence_immutable BEFORE UPDATE ON workflow_rel.calendar_intent
 FOR EACH ROW EXECUTE FUNCTION workflow_rel.calendar_evidence_immutable();
