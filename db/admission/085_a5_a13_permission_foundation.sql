-- REVIEW CANDIDATE ONLY. No login, password, ACL seeds, runtime environment or live provider.
DO $target$ BEGIN
 IF current_database() IS DISTINCT FROM 'neondb' OR current_user IS DISTINCT FROM 'neondb_owner'
 OR current_setting('neon.project_id',true) IS DISTINCT FROM 'holy-heart-67062063'
 OR current_setting('neon.branch_id',true) IS DISTINCT FROM 'br-soft-paper-a7pdzxfd'
 OR current_setting('neon.endpoint_id',true) IS DISTINCT FROM 'ep-floral-hill-a7fyjkwf'
 OR current_setting('server_version_num') IS DISTINCT FROM '180007'
 OR current_setting('oro.permission_085_approved',true) IS DISTINCT FROM '488fe288e1ee88d4e142766a0973651bd2802d9ed8ea511f69cc0f636bd29743'
 THEN RAISE EXCEPTION '085 target or specific approval mismatch'; END IF;
END $target$;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
LOCK TABLE workflow_rel.calendar_intent,platform.archive_intents,platform.archive_events IN ACCESS EXCLUSIVE MODE;
DO $preflight$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='084_a5_a13_schema_only.sql' AND checksum='682cfaab4e17e404758e17d0a45311cdc4074a699910a2b53de62a3546a44928')
 OR EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id LIKE '085%')
 OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('oro_a5_dispatcher','oro_a13_archiver'))
 OR to_regclass('platform.archive_scope_acl') IS NOT NULL
 OR (SELECT count(*) FROM workflow_rel.calendar_intent)<>0 OR (SELECT count(*) FROM platform.archive_intents)<>0 OR (SELECT count(*) FROM platform.archive_events)<>0
 OR (SELECT count(*) FROM pg_class c WHERE c.oid IN ('platform.archive_intents'::regclass,'platform.archive_events'::regclass) AND c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=c.oid) AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner))<>2
 OR (SELECT relacl::text FROM pg_class WHERE oid='workflow_rel.calendar_intent'::regclass) IS DISTINCT FROM '{neondb_owner=arwdDxtm/neondb_owner,oro_workflow_writer=ar/neondb_owner}'
 OR EXISTS(SELECT 1 FROM pg_default_acl WHERE defaclobjtype='r' AND defaclnamespace IN (0,'platform'::regnamespace,'workflow_rel'::regnamespace))
 OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND p.prosecdef)
 OR EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('platform','workflow_rel','public') AND EXISTS(SELECT 1 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE a.grantee=0 AND a.privilege_type='CREATE'))
 THEN RAISE EXCEPTION '085 preflight mismatch'; END IF;
END $preflight$;

-- Review body. Not executable independently on live systems.
CREATE ROLE oro_a5_dispatcher NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE oro_a13_archiver NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA platform,workflow_rel TO oro_a5_dispatcher;
GRANT SELECT ON workflow_rel.writer_acl,workflow_rel.actor_acl TO oro_a5_dispatcher;
GRANT SELECT(alias_id,job_id,business) ON platform.job_source_alias TO oro_a5_dispatcher;
GRANT SELECT(job_id,business,phase,revision,evidence_sha256) ON platform.job_source_authority TO oro_a5_dispatcher;
GRANT SELECT(job_id,original_business,current_business,event_id) ON platform.job_calendar_historical_holds TO oro_a5_dispatcher;
GRANT SELECT(notion_id,business,wf_org,wf_phase,wf_authority_revision,wf_case_revision,google_calendar_event_id),UPDATE(wf_case_revision) ON platform.jobs TO oro_a5_dispatcher;
GRANT SELECT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence,event_id) ON platform.job_visits TO oro_a5_dispatcher;
GRANT SELECT ON workflow_rel.work_item,workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO oro_a5_dispatcher;
GRANT UPDATE(state,claimed_by,evidence_ref,provider_event_id,dispatch_plan,dispatch_sha256) ON workflow_rel.calendar_intent TO oro_a5_dispatcher;
CREATE POLICY wf_dispatch_acl_self ON workflow_rel.writer_acl FOR SELECT TO oro_a5_dispatcher USING(role_name=current_user);
CREATE POLICY wf_dispatch_actor_read ON workflow_rel.actor_acl FOR SELECT TO oro_a5_dispatcher USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.org_id=actor_acl.org_id AND a.business=actor_acl.business));
CREATE POLICY wf_dispatch_jobs_read ON platform.jobs FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(wf_org,business,notion_id));
-- PostgreSQL row locks require UPDATE privilege; no mutation is permitted.
CREATE POLICY wf_dispatch_jobs_lock ON platform.jobs FOR UPDATE TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(wf_org,business,notion_id)) WITH CHECK(false);
CREATE POLICY wf_dispatch_visits_read ON platform.job_visits FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
CREATE POLICY wf_dispatch_n2_read ON platform.job_source_alias FOR SELECT TO oro_a5_dispatcher USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=job_source_alias.job_id));
CREATE POLICY wf_dispatch_n2_read ON platform.job_source_authority FOR SELECT TO oro_a5_dispatcher USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=job_source_authority.job_id));
CREATE POLICY wf_dispatch_n2_read ON platform.job_calendar_historical_holds FOR SELECT TO oro_a5_dispatcher USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=job_calendar_historical_holds.job_id));
CREATE POLICY wf_dispatch_read ON workflow_rel.work_item FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id));
CREATE POLICY wf_dispatch_read ON workflow_rel.visit_item FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id));
CREATE POLICY wf_dispatch_read ON workflow_rel.visit_history FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id));
CREATE POLICY wf_dispatch_read ON workflow_rel.receipt FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id));
CREATE POLICY wf_dispatch_read ON workflow_rel.calendar_intent FOR SELECT TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id));
CREATE POLICY wf_dispatch_intent_write ON workflow_rel.calendar_intent FOR UPDATE TO oro_a5_dispatcher USING(workflow_rel.writer_allowed(org_id,business,job_id)) WITH CHECK(workflow_rel.writer_allowed(org_id,business,job_id));
-- Archive membership stays empty until a separately approved exact scope admission.
CREATE TABLE platform.archive_scope_acl(role_name name NOT NULL,org_id text NOT NULL,legal_entity_id text NOT NULL,scope_id text NOT NULL,PRIMARY KEY(role_name,org_id,legal_entity_id,scope_id));
ALTER TABLE platform.archive_scope_acl ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform.archive_scope_acl FROM PUBLIC;
GRANT USAGE ON SCHEMA platform TO oro_a13_archiver;
GRANT SELECT ON platform.archive_scope_acl TO oro_a13_archiver;
GRANT SELECT,INSERT ON platform.archive_intents,platform.archive_events TO oro_a13_archiver;
GRANT UPDATE(reserved_at) ON platform.archive_intents TO oro_a13_archiver;
CREATE POLICY archive_acl_self ON platform.archive_scope_acl FOR SELECT TO oro_a13_archiver USING(role_name=current_user);
CREATE POLICY archive_intent_select ON platform.archive_intents FOR SELECT TO oro_a13_archiver USING(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id));
CREATE POLICY archive_intent_insert ON platform.archive_intents FOR INSERT TO oro_a13_archiver WITH CHECK(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id));
CREATE POLICY archive_intent_lock_only ON platform.archive_intents FOR UPDATE TO oro_a13_archiver USING(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id)) WITH CHECK(false);
CREATE POLICY archive_event_read ON platform.archive_events FOR SELECT TO oro_a13_archiver USING(EXISTS (SELECT 1 FROM platform.archive_intents i WHERE i.manifest_hash=archive_events.manifest_hash));
CREATE POLICY archive_event_append ON platform.archive_events FOR INSERT TO oro_a13_archiver WITH CHECK(EXISTS (SELECT 1 FROM platform.archive_intents i WHERE i.manifest_hash=archive_events.manifest_hash));

DO $postflight$ DECLARE a5 name:='oro_a5_dispatcher'; a13 name:='oro_a13_archiver'; BEGIN
 IF (SELECT count(*) FROM pg_roles WHERE rolname IN(a5,a13) AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls)<>2
 OR EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN pg_roles m WHERE r.rolname IN(a5,a13) AND r.oid<>m.oid AND pg_has_role(r.oid,m.oid,'MEMBER'))
 OR EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN('platform','workflow_rel','public') AND (has_schema_privilege(a5,n.oid,'CREATE') OR has_schema_privilege(a13,n.oid,'CREATE')))
 OR has_database_privilege(a5,current_database(),'CREATE') OR has_database_privilege(a13,current_database(),'CREATE')
 OR (SELECT count(*) FROM workflow_rel.writer_acl WHERE role_name=a5)<>0 OR (SELECT count(*) FROM platform.archive_scope_acl)<>0
 OR (SELECT count(*) FROM workflow_rel.calendar_intent)<>0 OR (SELECT count(*) FROM platform.archive_intents)<>0 OR (SELECT count(*) FROM platform.archive_events)<>0
 OR (SELECT count(*) FROM pg_class c WHERE c.oid IN ('platform.archive_scope_acl'::regclass,'platform.archive_intents'::regclass,'platform.archive_events'::regclass) AND c.relrowsecurity)<>3
 OR (SELECT count(*) FROM pg_policy p WHERE p.polrelid='platform.archive_scope_acl'::regclass)<>1
 OR (SELECT count(*) FROM pg_policy p WHERE p.polrelid='platform.archive_intents'::regclass)<>3
 OR (SELECT count(*) FROM pg_policy p WHERE p.polrelid='platform.archive_events'::regclass)<>2
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND (has_table_privilege(a5,c.oid,'DELETE,TRUNCATE') OR has_table_privilege(a13,c.oid,'DELETE,TRUNCATE')))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a5,c.oid,'INSERT'))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a13,c.oid,'INSERT') AND c.oid NOT IN ('platform.archive_intents'::regclass,'platform.archive_events'::regclass))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a5,c.oid,'UPDATE') AND c.oid NOT IN ('platform.jobs'::regclass,'workflow_rel.calendar_intent'::regclass))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a13,c.oid,'UPDATE') AND c.oid<>'platform.archive_intents'::regclass)
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a13,c.oid,'SELECT') AND c.oid NOT IN ('platform.archive_scope_acl'::regclass,'platform.archive_intents'::regclass,'platform.archive_events'::regclass))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege(a5,c.oid,'SELECT') AND c.oid NOT IN ('platform.jobs'::regclass,'platform.job_visits'::regclass,'platform.job_source_alias'::regclass,'platform.job_source_authority'::regclass,'platform.job_calendar_historical_holds'::regclass,'workflow_rel.writer_acl'::regclass,'workflow_rel.actor_acl'::regclass,'workflow_rel.work_item'::regclass,'workflow_rel.visit_item'::regclass,'workflow_rel.visit_history'::regclass,'workflow_rel.receipt'::regclass,'workflow_rel.calendar_intent'::regclass))
 OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid='workflow_rel.calendar_intent'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(a5,a.attrelid,a.attnum,'UPDATE'))<>6
 OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid='platform.jobs'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(a5,a.attrelid,a.attnum,'UPDATE'))<>1
 OR NOT has_column_privilege(a5,'platform.jobs','wf_case_revision','UPDATE')
 OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid='platform.archive_intents'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(a13,a.attrelid,a.attnum,'UPDATE'))<>1
 OR NOT has_column_privilege(a13,'platform.archive_intents','reserved_at','UPDATE')
 THEN RAISE EXCEPTION '085 postflight role or scope mismatch'; END IF;
END $postflight$;
-- Orchestrator registers exact approved wrapper SHA-256 in same transaction only after postflight.
