-- Offline 078 rehearsal candidate; explicitly NOT runnable on any Neon endpoint.
-- Exact tested relational DDL body. No roles, grants, admissions or business DML.
-- Intended to run in a single transaction under an isolated fixture database only.
DO $$ BEGIN
 IF NOT ((current_database() ~ '^a2_[a-f0-9]{32}$'
  AND host(inet_server_addr()) IN ('127.0.0.1','::1')
  AND coalesce(current_setting('neon.branch_id',true),'')=''
  AND coalesce(current_setting('neon.project_id',true),'')=''
  AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE)
  OR current_setting('oro.workflow_schema_rehearsal_approved',true) IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'workflow rehearsal requires approved isolated database'; END IF;
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE
  migration_id='074_n2_authority_registry.sql'
  AND checksum='74f8ad65214d1b7cfc5a4437b0909ad253e201c4ba6ef6d1b46774fcbb65780a')
 THEN RAISE EXCEPTION 'workflow requires exact registered 074'; END IF;
 IF to_regnamespace('workflow_rel') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid IN
   (to_regclass('platform.jobs'),to_regclass('platform.job_visits'))
   AND attnum>0 AND NOT attisdropped AND left(attname,3)='wf_')
 OR EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id LIKE '078%')
 THEN RAISE EXCEPTION 'existing or partial workflow schema requires reconciliation'; END IF;
END $$;
CREATE SCHEMA workflow_rel;
-- One canonical job and visit registry: existing platform tables.
ALTER TABLE platform.jobs ADD COLUMN wf_org text,
 ADD COLUMN wf_phase text NOT NULL DEFAULT 'legacy' CHECK(wf_phase IN ('legacy','prepared','active','hold')),
 ADD COLUMN wf_authority_revision integer NOT NULL DEFAULT 0 CHECK(wf_authority_revision>=0),
 ADD COLUMN wf_case_revision integer NOT NULL DEFAULT 0 CHECK(wf_case_revision>=0),
 ADD CONSTRAINT wf_job_scope UNIQUE(wf_org,business,notion_id),
 ADD CONSTRAINT wf_job_admission CHECK((wf_phase='legacy' AND wf_org IS NULL AND wf_authority_revision=0 AND wf_case_revision=0) OR
 (wf_phase<>'legacy' AND wf_org IS NOT NULL AND length(wf_org)>0 AND wf_authority_revision>0));
ALTER TABLE platform.job_visits ADD COLUMN wf_org text,ADD COLUMN wf_business text,
 ADD COLUMN wf_status text CHECK(wf_status IN ('needs_booking','proposed','booked','departed','on_site','complete','cancelled','no_access')),
 ADD COLUMN wf_revision integer CHECK(wf_revision>=0), ADD COLUMN wf_access text CHECK(wf_access IN ('verified','unverified')),
 ADD COLUMN wf_access_evidence text, ADD COLUMN wf_appointment_evidence text,
 ADD CONSTRAINT wf_visit_scope UNIQUE(wf_org,wf_business,job_id,id),
 ADD CONSTRAINT wf_visit_ref FOREIGN KEY(wf_org,wf_business,job_id) REFERENCES platform.jobs(wf_org,business,notion_id),
 ADD CONSTRAINT wf_visit_admission CHECK((wf_org IS NULL AND wf_business IS NULL AND wf_status IS NULL AND wf_revision IS NULL AND wf_access IS NULL AND wf_access_evidence IS NULL AND wf_appointment_evidence IS NULL)
 OR(wf_org IS NOT NULL AND wf_business IS NOT NULL AND wf_status IS NOT NULL AND wf_revision IS NOT NULL AND wf_access IS NOT NULL
 AND (wf_access='unverified' OR nullif(trim(wf_access_evidence),'') IS NOT NULL)
 AND (wf_status<>'booked' OR nullif(trim(wf_appointment_evidence),'') IS NOT NULL)));
CREATE TABLE workflow_rel.work_item(
 org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,id text NOT NULL,description text NOT NULL,location text,
 authority text NOT NULL CHECK(authority IN('proposed','approved','declined','withdrawn')),approval_ref text,
 progress text NOT NULL CHECK(progress IN('not_started','in_progress','complete')),
 charging text NOT NULL CHECK(charging IN('undecided','no_charge','chargeable')),payer_id text,
 blockers jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(blockers)='array'),report_required boolean NOT NULL,
 PRIMARY KEY(org_id,business,job_id,id), FOREIGN KEY(org_id,business,job_id) REFERENCES platform.jobs(wf_org,business,notion_id));
CREATE TABLE workflow_rel.visit_item(
 org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,visit_id text NOT NULL,item_id text NOT NULL,
 PRIMARY KEY(org_id,business,job_id,visit_id,item_id),
 FOREIGN KEY(org_id,business,job_id,visit_id) REFERENCES platform.job_visits(wf_org,wf_business,job_id,id),
 FOREIGN KEY(org_id,business,job_id,item_id) REFERENCES workflow_rel.work_item(org_id,business,job_id,id));
CREATE TABLE workflow_rel.visit_history(
 org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,visit_id text NOT NULL,revision integer NOT NULL,
 status text NOT NULL,date text,time text,appointment_evidence text,reason text NOT NULL,
 PRIMARY KEY(org_id,business,job_id,visit_id,revision),
 FOREIGN KEY(org_id,business,job_id,visit_id) REFERENCES platform.job_visits(wf_org,wf_business,job_id,id));
CREATE TABLE workflow_rel.receipt(
 org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,intent_id text NOT NULL,fingerprint text NOT NULL CHECK(fingerprint~'^[a-f0-9]{64}$'),
 case_revision integer NOT NULL,visit_id text NOT NULL,visit_revision integer NOT NULL CHECK(visit_revision>=0),PRIMARY KEY(org_id,business,job_id,intent_id),
 UNIQUE(org_id,business,job_id,case_revision), UNIQUE(org_id,business,job_id,visit_id,visit_revision), UNIQUE(org_id,business,job_id,intent_id,visit_id,visit_revision),
 FOREIGN KEY(org_id,business,job_id,visit_id) REFERENCES platform.job_visits(wf_org,wf_business,job_id,id));
CREATE TABLE workflow_rel.calendar_intent(
 org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,intent_id text NOT NULL,visit_id text NOT NULL,visit_revision integer NOT NULL,
 action text NOT NULL CHECK(action IN('reconcile_slot','remove_slot')),state text NOT NULL CHECK(state IN('pending','claimed','uncertain','confirmed')),
 PRIMARY KEY(org_id,business,job_id,intent_id),
 FOREIGN KEY(org_id,business,job_id,intent_id,visit_id,visit_revision) REFERENCES workflow_rel.receipt(org_id,business,job_id,intent_id,visit_id,visit_revision),
 FOREIGN KEY(org_id,business,job_id,visit_id) REFERENCES platform.job_visits(wf_org,wf_business,job_id,id));
-- A distinct constrained DB role is granted an exact job scope by the fixture administrator.
-- Not a session variable supplied by an HTTP request, and not a second job registry.
CREATE TABLE workflow_rel.writer_acl(role_name name NOT NULL,org_id text NOT NULL,business text NOT NULL,job_id text NOT NULL,
 PRIMARY KEY(role_name,org_id,business,job_id),FOREIGN KEY(org_id,business,job_id) REFERENCES platform.jobs(wf_org,business,notion_id));
CREATE TABLE workflow_rel.actor_acl(actor_email text NOT NULL,org_id text NOT NULL,business text NOT NULL,can_edit_visit boolean NOT NULL DEFAULT false, PRIMARY KEY(actor_email,org_id,business));
-- Membership edits and command admission serialize on one actor/org/entity key.
CREATE FUNCTION workflow_rel.actor_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.actor_email,OLD.org_id,OLD.business) IS DISTINCT FROM (NEW.actor_email,NEW.org_id,NEW.business) THEN RAISE EXCEPTION 'workflow membership identity immutable'; END IF;
 IF TG_OP='DELETE' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('workflow-actor:'||OLD.org_id||':'||OLD.business||':'||OLD.actor_email,0));
  RETURN OLD;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('workflow-actor:'||NEW.org_id||':'||NEW.business||':'||NEW.actor_email,0));
 RETURN NEW;
END $$;
CREATE TRIGGER wf_actor_lock BEFORE INSERT OR UPDATE OR DELETE ON workflow_rel.actor_acl FOR EACH ROW EXECUTE FUNCTION workflow_rel.actor_lock();
CREATE FUNCTION workflow_rel.writer_allowed(org text,biz text,jid text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM workflow_rel.writer_acl WHERE role_name=current_user AND org_id=org AND business=biz AND job_id=jid)
$$;
CREATE FUNCTION workflow_rel.canonical(raw text) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT a.job_id FROM platform.job_source_alias a WHERE a.alias_id=lower(replace(raw,'-',''))),lower(replace(raw,'-','')))
$$;
CREATE FUNCTION workflow_rel.lock_job(raw text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE canonical text:=workflow_rel.canonical(raw);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('n1-copy:job:'||canonical));
END $$;
CREATE FUNCTION workflow_rel.protected(raw text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM platform.jobs j WHERE j.wf_phase<>'legacy' AND (lower(replace(j.notion_id,'-',''))=workflow_rel.canonical(raw) OR lower(replace(j.notion_id,'-',''))=lower(replace(raw,'-',''))))
$$;
CREATE FUNCTION workflow_rel.immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'workflow history immutable'; END $$;
CREATE TRIGGER wf_receipt_immutable BEFORE UPDATE OR DELETE ON workflow_rel.receipt FOR EACH ROW EXECUTE FUNCTION workflow_rel.immutable();
CREATE TRIGGER wf_history_immutable BEFORE UPDATE OR DELETE ON workflow_rel.visit_history FOR EACH ROW EXECUTE FUNCTION workflow_rel.immutable();
CREATE TRIGGER wf_history_no_truncate BEFORE TRUNCATE ON workflow_rel.visit_history FOR EACH STATEMENT EXECUTE FUNCTION workflow_rel.immutable();
CREATE TRIGGER wf_receipt_no_truncate BEFORE TRUNCATE ON workflow_rel.receipt FOR EACH STATEMENT EXECUTE FUNCTION workflow_rel.immutable();
CREATE FUNCTION workflow_rel.guard_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN PERFORM workflow_rel.lock_job(OLD.notion_id);IF workflow_rel.protected(OLD.notion_id) THEN RAISE EXCEPTION 'workflow job fenced'; END IF;RETURN OLD; END IF;
 IF TG_OP='INSERT' THEN PERFORM workflow_rel.lock_job(NEW.notion_id);IF NEW.wf_phase<>'legacy' OR workflow_rel.protected(NEW.notion_id) THEN RAISE EXCEPTION 'workflow job fenced'; END IF;RETURN NEW; END IF;
 PERFORM workflow_rel.lock_job(OLD.notion_id);PERFORM workflow_rel.lock_job(NEW.notion_id);
 IF OLD.wf_phase<>NEW.wf_phase THEN
  -- Only the table owner/admin can admit scope; legacy and command roles never get these column grants.
  IF NEW.wf_authority_revision<>OLD.wf_authority_revision+1 OR NEW.wf_case_revision<>OLD.wf_case_revision OR
  (OLD.notion_id,OLD.business) IS DISTINCT FROM (NEW.notion_id,NEW.business) OR
  (OLD.wf_org IS NOT NULL AND OLD.wf_org IS DISTINCT FROM NEW.wf_org) OR
  NOT ((OLD.wf_phase='legacy' AND NEW.wf_phase='prepared') OR(OLD.wf_phase='prepared' AND NEW.wf_phase IN('active','hold')) OR(OLD.wf_phase='active' AND NEW.wf_phase='hold') OR(OLD.wf_phase='hold' AND NEW.wf_phase='prepared'))
  THEN RAISE EXCEPTION 'workflow invalid authority transition'; END IF;
  IF NEW.wf_phase='active' AND EXISTS(SELECT 1 FROM platform.job_visits v
   WHERE workflow_rel.canonical(v.job_id)=lower(replace(NEW.notion_id,'-','')) AND (v.job_id<>NEW.notion_id OR v.wf_org IS DISTINCT FROM NEW.wf_org OR v.wf_business IS DISTINCT FROM NEW.business OR v.wf_revision IS NULL))
  THEN RAISE EXCEPTION 'workflow historical visits require explicit classification'; END IF;

 ELSIF (OLD.wf_org,OLD.wf_authority_revision) IS DISTINCT FROM (NEW.wf_org,NEW.wf_authority_revision) THEN RAISE EXCEPTION 'workflow authority immutable';
 ELSIF OLD.wf_case_revision<>NEW.wf_case_revision AND (OLD.wf_phase<>'active' OR NEW.wf_case_revision<>OLD.wf_case_revision+1 OR NOT workflow_rel.writer_allowed(OLD.wf_org,OLD.business,OLD.notion_id)) THEN RAISE EXCEPTION 'workflow case revision fenced'; END IF;
 IF (workflow_rel.protected(OLD.notion_id) OR workflow_rel.protected(NEW.notion_id)) AND
 (OLD.notion_id,OLD.business,OLD.scheduled_at,OLD.completed_at,OLD.departed_at,OLD.status) IS DISTINCT FROM
 (NEW.notion_id,NEW.business,NEW.scheduled_at,NEW.completed_at,NEW.departed_at,NEW.status)
 THEN RAISE EXCEPTION 'workflow job schedule fenced'; END IF;
 -- Additional legacy workflow projections may not bypass the typed visit
 -- state through a second status field, calendar pointer, or contact flag.
 IF (workflow_rel.protected(OLD.notion_id) OR workflow_rel.protected(NEW.notion_id)) AND EXISTS(
 SELECT 1 FROM unnest(ARRAY['status_raw','status_main','status_sub','scheduled_end','google_calendar_event_id',
  'key_pickup_on','keys_returned','keys_returned_at','key_collect_date','key_collect_time','key_collect_event_id',
  'key_return_date','key_return_time','key_return_event_id','waiting_follow_date','waiting_follow_time','waiting_event_id',
  'scheduled_email_send','last_schedule_emailed','schedule_recipient','schedule_contact_name','schedule_contact_phone',
  'first_booking_sms_at','reminder_paused_at','rework','contact_state','contact_party','intro_email_status',
  'neighbour_contacted','neighbour_contacted_at','inactive']) AS protected_column(key)
 WHERE to_jsonb(OLD)->protected_column.key IS DISTINCT FROM to_jsonb(NEW)->protected_column.key)
 THEN RAISE EXCEPTION 'workflow legacy projection fenced'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wf_job_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.jobs FOR EACH ROW EXECUTE FUNCTION workflow_rel.guard_job();
CREATE FUNCTION workflow_rel.guard_visit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_protected boolean:=false; new_protected boolean:=false;
BEGIN
 IF TG_OP IN('UPDATE','DELETE') THEN PERFORM workflow_rel.lock_job(OLD.job_id);old_protected:=workflow_rel.protected(OLD.job_id); END IF;
 IF TG_OP IN('INSERT','UPDATE') THEN PERFORM workflow_rel.lock_job(NEW.job_id);new_protected:=workflow_rel.protected(NEW.job_id); END IF;
 IF TG_OP='DELETE' THEN IF old_protected THEN RAISE EXCEPTION 'workflow visit deletion fenced'; END IF; RETURN OLD; END IF;
 IF old_protected OR new_protected THEN
  IF NOT new_protected OR workflow_rel.canonical(NEW.job_id)<>NEW.job_id OR NOT workflow_rel.writer_allowed(NEW.wf_org,NEW.wf_business,NEW.job_id) OR
     NOT EXISTS(SELECT 1 FROM platform.jobs WHERE notion_id=NEW.job_id AND wf_org=NEW.wf_org AND business=NEW.wf_business AND wf_phase='active')
  THEN RAISE EXCEPTION 'workflow visit writer fenced'; END IF;
  IF TG_OP='UPDATE' THEN
   IF (OLD.id,OLD.job_id,OLD.wf_org,OLD.wf_business,OLD.position,OLD.event_id,OLD.place) IS DISTINCT FROM
      (NEW.id,NEW.job_id,NEW.wf_org,NEW.wf_business,NEW.position,NEW.event_id,NEW.place)
      OR OLD.wf_status IN('complete','cancelled','no_access') OR OLD.wf_revision IS NULL OR NEW.wf_revision<>OLD.wf_revision+1
   THEN RAISE EXCEPTION 'workflow visit history fenced'; END IF;
  ELSIF NEW.wf_revision<>0 OR NEW.event_id<>'' THEN RAISE EXCEPTION 'workflow new visit invalid'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wf_visit_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.job_visits FOR EACH ROW EXECUTE FUNCTION workflow_rel.guard_visit();
CREATE FUNCTION workflow_rel.legacy_relation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN('UPDATE','DELETE') THEN PERFORM workflow_rel.lock_job(OLD.job_id);IF workflow_rel.protected(OLD.job_id) THEN RAISE EXCEPTION 'workflow legacy relation fenced'; END IF;END IF;
 IF TG_OP IN('INSERT','UPDATE') THEN PERFORM workflow_rel.lock_job(NEW.job_id);IF workflow_rel.protected(NEW.job_id) THEN RAISE EXCEPTION 'workflow legacy relation fenced'; END IF;RETURN NEW;END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER wf_depart_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.departures FOR EACH ROW EXECUTE FUNCTION workflow_rel.legacy_relation();
CREATE TRIGGER wf_leave_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.leaves FOR EACH ROW EXECUTE FUNCTION workflow_rel.legacy_relation();
CREATE TRIGGER wf_book_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.booking_cards FOR EACH ROW EXECUTE FUNCTION workflow_rel.legacy_relation();
CREATE TRIGGER wf_step_guard BEFORE INSERT OR UPDATE OR DELETE ON platform.job_step_log FOR EACH ROW EXECUTE FUNCTION workflow_rel.legacy_relation();
-- Both runtime roles must be non-owner, non-superuser and receive no TRUNCATE/DDL grant.

-- Deferred transaction proof: a standalone visit mutation is incomplete even
-- by the narrow writer. The actual job revision, work linkage, receipt and
-- exact preceding history must commit together.
CREATE FUNCTION workflow_rel.visit_commit_integrity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.wf_org IS NULL THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM workflow_rel.visit_item l WHERE (l.org_id,l.business,l.job_id,l.visit_id)=(NEW.wf_org,NEW.wf_business,NEW.job_id,NEW.id)) OR
 NOT EXISTS(SELECT 1 FROM workflow_rel.receipt r JOIN platform.jobs j ON (j.wf_org,j.business,j.notion_id)=(r.org_id,r.business,r.job_id)
 WHERE (r.org_id,r.business,r.job_id,r.visit_id)=(NEW.wf_org,NEW.wf_business,NEW.job_id,NEW.id) AND r.case_revision=j.wf_case_revision AND r.visit_revision=NEW.wf_revision)
 THEN RAISE EXCEPTION 'workflow visit requires atomic work linkage and receipt'; END IF;
 IF TG_OP='UPDATE' AND NOT EXISTS(SELECT 1 FROM workflow_rel.visit_history h
 WHERE (h.org_id,h.business,h.job_id,h.visit_id,h.revision,h.status)=(OLD.wf_org,OLD.wf_business,OLD.job_id,OLD.id,OLD.wf_revision,OLD.wf_status)
 AND h.date IS NOT DISTINCT FROM nullif(OLD.visit_date,'')
 AND h.time IS NOT DISTINCT FROM CASE WHEN OLD.visit_date='' THEN NULL ELSE OLD.visit_time END
 AND h.appointment_evidence IS NOT DISTINCT FROM OLD.wf_appointment_evidence)
 THEN RAISE EXCEPTION 'workflow visit requires atomic exact prior history'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER wf_visit_atomic AFTER INSERT OR UPDATE ON platform.job_visits DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workflow_rel.visit_commit_integrity();
CREATE FUNCTION workflow_rel.job_commit_integrity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.wf_case_revision<>NEW.wf_case_revision THEN
  IF NOT EXISTS(SELECT 1 FROM workflow_rel.receipt r WHERE (r.org_id,r.business,r.job_id,r.case_revision)=(NEW.wf_org,NEW.business,NEW.notion_id,NEW.wf_case_revision)) THEN RAISE EXCEPTION 'workflow job revision requires atomic receipt'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER wf_job_atomic AFTER UPDATE ON platform.jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workflow_rel.job_commit_integrity();
