-- Isolated-only claim credential for workflow calendar intents.
-- Does not modify 078. Not runnable on Neon or production.
DO $$ BEGIN
 IF NOT ((current_database() ~ '^a2_[a-f0-9]{32}$'
  AND host(inet_server_addr()) IN ('127.0.0.1','::1')
  AND coalesce(current_setting('neon.branch_id',true),'')=''
  AND coalesce(current_setting('neon.project_id',true),'')=''
  AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE)
  OR current_setting('oro.workflow_calendar_claim_approved',true) IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'workflow calendar claim requires approved isolated database'; END IF;
 IF to_regclass('workflow_rel.calendar_intent') IS NULL
 THEN RAISE EXCEPTION 'workflow calendar claim requires isolated 078 rehearsal schema'; END IF;
END $$;
ALTER TABLE workflow_rel.calendar_intent
 ADD COLUMN IF NOT EXISTS claimed_by text;
ALTER TABLE workflow_rel.calendar_intent
 DROP CONSTRAINT IF EXISTS wf_calendar_claim_credential;
ALTER TABLE workflow_rel.calendar_intent
 ADD CONSTRAINT wf_calendar_claim_credential CHECK (
  (state='pending' AND claimed_by IS NULL)
  OR (state<>'pending' AND nullif(trim(claimed_by),'') IS NOT NULL)
  OR (state IN ('uncertain','confirmed') AND claimed_by IS NULL)
 );
