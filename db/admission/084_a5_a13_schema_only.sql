-- REVIEW CANDIDATE ONLY — do not execute without separate installation approval.
-- Exact new work branch, not the historical branch. Original isolated sources unchanged.
-- Execute in one transaction; management must verify a fresh encrypted backup and
-- exact approved SHA before setting the transaction-local approval marker.
DO $target$ BEGIN
 IF current_database() IS DISTINCT FROM 'neondb'
 OR current_user IS DISTINCT FROM 'neondb_owner'
 OR current_setting('neon.project_id',true) IS DISTINCT FROM 'holy-heart-67062063'
 OR current_setting('neon.branch_id',true) IS DISTINCT FROM 'br-soft-paper-a7pdzxfd'
 OR current_setting('neon.endpoint_id',true) IS DISTINCT FROM 'ep-floral-hill-a7fyjkwf'
 OR current_setting('server_version_num') IS DISTINCT FROM '180007'
 OR current_setting('oro.schema_084_approved',true) IS DISTINCT FROM '79e08680ea3e3497cb675603db9d91799c3f126ced498226050130b9053ac87b'
 THEN RAISE EXCEPTION '084 target or specific approval mismatch'; END IF;
END $target$;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
LOCK TABLE workflow_rel.calendar_intent IN ACCESS EXCLUSIVE MODE;
DO $preflight$ DECLARE c pg_class%ROWTYPE; BEGIN
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='078_workflow_relational_foundation.sql' AND checksum='683bce60acb1252bf905bf810855961c117221a526ebd8528490a57d516290a8')
 OR EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id ~ '^(075|079|081|082|083|084)')
 THEN RAISE EXCEPTION '084 migration identity mismatch'; END IF;
 SELECT * INTO STRICT c FROM pg_class WHERE oid='workflow_rel.calendar_intent'::regclass;
 IF pg_get_userbyid(c.relowner)<>'neondb_owner' OR NOT c.relrowsecurity OR c.relforcerowsecurity
 OR c.relacl::text IS DISTINCT FROM '{neondb_owner=arwdDxtm/neondb_owner,oro_workflow_writer=ar/neondb_owner}'
 OR (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) IS DISTINCT FROM ARRAY['org_id','business','job_id','intent_id','visit_id','visit_revision','action','state']
 OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
 OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND attacl IS NOT NULL)
 OR (SELECT count(*) FROM pg_policy WHERE polrelid=c.oid)<>1
 OR NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=c.oid AND polname='wf_scoped' AND polcmd='*' AND polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname='oro_workflow_writer')] AND pg_get_expr(polqual,polrelid)='workflow_rel.writer_allowed(org_id, business, job_id)' AND pg_get_expr(polwithcheck,polrelid)='workflow_rel.writer_allowed(org_id, business, job_id)')
 THEN RAISE EXCEPTION '084 existing calendar guard mismatch'; END IF;
 IF (SELECT count(*) FROM workflow_rel.calendar_intent)<>0
 OR to_regclass('platform.archive_intents') IS NOT NULL OR to_regclass('platform.archive_events') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_default_acl WHERE defaclobjtype='r' AND defaclnamespace IN (0,'platform'::regnamespace,'workflow_rel'::regnamespace))
 THEN RAISE EXCEPTION '084 requires empty untouched tables and no default table grants'; END IF;
END $preflight$;

-- Source: db/drafts/079-workflow-calendar-claim.sql
ALTER TABLE workflow_rel.calendar_intent
 ADD COLUMN claimed_by text;
ALTER TABLE workflow_rel.calendar_intent
 ADD CONSTRAINT wf_calendar_claim_credential CHECK (
  (state='pending' AND claimed_by IS NULL)
  OR (state<>'pending' AND nullif(trim(claimed_by),'') IS NOT NULL)
  OR (state IN ('uncertain','confirmed') AND claimed_by IS NULL)
 );

-- Source: db/drafts/082-workflow-calendar-evidence.sql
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

-- Source: db/drafts/083-workflow-calendar-dispatch.sql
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

-- Source: db/migrations/075_a13_archive_contract.sql
CREATE TABLE platform.archive_intents (
 manifest_hash text PRIMARY KEY CHECK(manifest_hash ~ '^[a-f0-9]{64}$'),
 org_id text NOT NULL CHECK(org_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 legal_entity_id text NOT NULL CHECK(legal_entity_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 scope_id text NOT NULL CHECK(scope_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 source_account_id text NOT NULL CHECK(source_account_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 source_object_id text NOT NULL CHECK(source_object_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 source_revision text NOT NULL CHECK(source_revision ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 26214400),
 target_account_id text NOT NULL CHECK(target_account_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 target_root_id text NOT NULL CHECK(target_root_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 target_folder_id text NOT NULL CHECK(target_folder_id ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 target_object_id text NOT NULL UNIQUE CHECK(target_object_id ~ '^[A-Za-z0-9_.:@-]{1,160}$' AND target_object_id<>source_object_id),
 mime_type text NOT NULL CHECK(mime_type IN ('application/octet-stream','application/pdf','text/plain','image/jpeg','image/png')),
 sharing_sha256 text NOT NULL CHECK(sharing_sha256 ~ '^[a-f0-9]{64}$'),
 filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 180 AND filename=trim(filename) AND filename NOT IN ('.','..') AND strpos(filename,'/')=0 AND strpos(filename,chr(92))=0 AND filename !~ '[[:cntrl:]]'),
 sensitive boolean NOT NULL,
 approval_ref text NOT NULL CHECK(approval_ref ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 approved_by text NOT NULL CHECK(approved_by ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
 sensitive_confirmed boolean NOT NULL CHECK(NOT sensitive OR sensitive_confirmed),
 reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(org_id,approval_ref),
 UNIQUE(org_id,source_account_id,source_object_id,source_revision),
 UNIQUE(org_id,legal_entity_id,scope_id,sha256)
);
-- An intent row itself is the immutable copy-start reservation. Even a crash
-- without an event blocks replay. No automatic deletion or recovery.
CREATE TABLE platform.archive_events (
 manifest_hash text NOT NULL REFERENCES platform.archive_intents(manifest_hash),
 seq integer NOT NULL,
 state text NOT NULL,
 object_id text,
 verified_sha text,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(manifest_hash,seq),
 CHECK ((seq=1 AND state='unknown' AND object_id IS NULL AND verified_sha IS NULL)
     OR (seq=1 AND state='copied' AND object_id IS NOT NULL AND object_id ~ '^[A-Za-z0-9_.:@-]{1,160}$' AND verified_sha IS NULL)
     OR (seq=2 AND state='verified' AND object_id IS NOT NULL AND object_id ~ '^[A-Za-z0-9_.:@-]{1,160}$' AND verified_sha IS NOT NULL AND verified_sha ~ '^[a-f0-9]{64}$')
     OR (seq=3 AND state='registered' AND object_id IS NOT NULL AND object_id ~ '^[A-Za-z0-9_.:@-]{1,160}$' AND verified_sha IS NOT NULL AND verified_sha ~ '^[a-f0-9]{64}$'))
);
CREATE FUNCTION platform.archive_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE intent platform.archive_intents%ROWTYPE; prior platform.archive_events%ROWTYPE;
BEGIN
 SELECT * INTO STRICT intent FROM platform.archive_intents WHERE manifest_hash=NEW.manifest_hash FOR UPDATE;
 IF NEW.object_id IS NOT NULL AND (NEW.object_id<>intent.target_object_id OR NEW.object_id=intent.source_object_id) THEN
   RAISE EXCEPTION 'archive source is not a copy';
 END IF;
 IF NEW.seq>1 THEN
   SELECT * INTO STRICT prior FROM platform.archive_events WHERE manifest_hash=NEW.manifest_hash AND seq=NEW.seq-1;
   IF prior.state IS DISTINCT FROM (CASE NEW.seq WHEN 2 THEN 'copied' ELSE 'verified' END)
     OR prior.object_id IS DISTINCT FROM NEW.object_id OR NEW.verified_sha IS DISTINCT FROM intent.sha256
   THEN RAISE EXCEPTION 'archive transition evidence invalid'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER archive_event_sequence BEFORE INSERT ON platform.archive_events FOR EACH ROW EXECUTE FUNCTION platform.archive_event_guard();
CREATE FUNCTION platform.archive_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'archive ledger is immutable'; END $$;
CREATE TRIGGER archive_intents_immutable BEFORE UPDATE OR DELETE ON platform.archive_intents FOR EACH ROW EXECUTE FUNCTION platform.archive_immutable();
CREATE TRIGGER archive_events_immutable BEFORE UPDATE OR DELETE ON platform.archive_events FOR EACH ROW EXECUTE FUNCTION platform.archive_immutable();
CREATE TRIGGER archive_intents_no_truncate BEFORE TRUNCATE ON platform.archive_intents FOR EACH STATEMENT EXECUTE FUNCTION platform.archive_immutable();
CREATE TRIGGER archive_events_no_truncate BEFORE TRUNCATE ON platform.archive_events FOR EACH STATEMENT EXECUTE FUNCTION platform.archive_immutable();

-- Source: db/drafts/081_a13_archive_filename_gate.sql
ALTER TABLE platform.archive_intents
  ADD COLUMN source_filename text NOT NULL;

ALTER TABLE platform.archive_intents
  ADD CONSTRAINT archive_intents_source_filename_shape CHECK (
    length(source_filename) BETWEEN 1 AND 180
    AND source_filename = trim(source_filename)
    AND source_filename NOT IN ('.','..')
    AND strpos(source_filename,'/') = 0
    AND strpos(source_filename, chr(92)) = 0
    AND source_filename !~ '[[:cntrl:]]'
  ),
  ADD CONSTRAINT archive_intents_filename_invisible CHECK (
    filename !~ U&'[\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0]'
    AND source_filename !~ U&'[\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0]'
    AND filename !~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
    AND source_filename !~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
  ),
  ADD CONSTRAINT archive_intents_sensitive_source_name CHECK (
    sensitive
    OR (
      source_filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|tfn|tax.?file|smsf|bank.?statement|payroll|tax.?id|account.?number|bsb)'
      AND filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|tfn|tax.?file|smsf|bank.?statement|payroll|tax.?id|account.?number|bsb)'
    )
  ),
  ADD CONSTRAINT archive_intents_sensitive_source_not_renamed CHECK (
    source_filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|bank.?statement)'
    OR filename ~* '(passport|driver.?s?.?licen[cs]e|medicare|bank.?statement)'
  );

-- New tables are deny-by-default until a separate permissions approval.
ALTER TABLE platform.archive_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.archive_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform.archive_intents,platform.archive_events FROM PUBLIC;

DO $postflight$ DECLARE c pg_class%ROWTYPE; BEGIN
 SELECT * INTO STRICT c FROM pg_class WHERE oid='workflow_rel.calendar_intent'::regclass;
 IF (SELECT count(*) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)<>13
 OR c.relacl::text IS DISTINCT FROM '{neondb_owner=arwdDxtm/neondb_owner,oro_workflow_writer=ar/neondb_owner}'
 OR NOT c.relrowsecurity OR c.relforcerowsecurity
 OR (SELECT count(*) FROM pg_policy WHERE polrelid=c.oid)<>1
 OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal AND tgenabled='O')<>3
 OR (SELECT count(*) FROM workflow_rel.calendar_intent)<>0
 OR (SELECT count(*) FROM platform.archive_intents)<>0 OR (SELECT count(*) FROM platform.archive_events)<>0
 OR (SELECT count(*) FROM pg_class t WHERE t.oid IN ('platform.archive_intents'::regclass,'platform.archive_events'::regclass) AND t.relrowsecurity AND pg_get_userbyid(t.relowner)='neondb_owner' AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a WHERE a.grantee<>t.relowner) AND NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=t.oid))<>2
 THEN RAISE EXCEPTION '084 post-install schema or privileges mismatch'; END IF;
END $postflight$;
-- Orchestrator registers exact approved wrapper SHA-256 in the same transaction after postflight; no registration on failure.
