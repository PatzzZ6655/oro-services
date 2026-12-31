-- A13 isolated candidate. This is deliberately NOT deployable to a real Neon
-- database yet. Use a separately approved target admission after isolated CI.
DO $$ BEGIN
 IF current_setting('oro.a13_isolated_approved',true) IS DISTINCT FROM '1'
 OR NOT (current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1')
     AND COALESCE(current_setting('neon.branch_id',true),'')='' AND COALESCE(current_setting('neon.project_id',true),'')='') IS TRUE
 THEN RAISE EXCEPTION 'A13 candidate is isolated-only'; END IF;
END $$;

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
