-- REHEARSAL ONLY. Not a production migration. Synthetic loopback database only.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
DO $guard$
BEGIN
 IF current_database() !~ '^a2_[0-9a-f]{32}$' OR inet_server_addr() IS NULL
    OR inet_server_addr() NOT IN ('127.0.0.1'::inet,'::1'::inet)
    OR nullif(current_setting('neon.branch_id',true),'') IS NOT NULL
    OR nullif(current_setting('neon.project_id',true),'') IS NOT NULL
    OR nullif(current_setting('neon.endpoint_id',true),'') IS NOT NULL
    OR current_setting('oro.a12_role_rehearsal_approved',true) IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'A12 rehearsal isolation guard'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('oro_a12_runtime','oro_a12_lock_owner'))
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='a12_priv')
 THEN RAISE EXCEPTION 'A12 role or helper already exists'; END IF;
 IF EXISTS(SELECT 1 FROM (VALUES ('jobs','notion_id'),('jobs','business'),('jobs','title'),('jobs','status'),('jobs','status_raw'),('jobs','address'),('jobs','priority'),('jobs','emergency'),('jobs','work_order_number'),('jobs','email_thread_id'),('jobs','scheduled_at'),('jobs','google_calendar_event_id'),('jobs','intro_email_status'),('jobs','notion_created_at'),('jobs','edited_at'),('jobs','contact_state'),('jobs','inactive'),('jobs','customer_id'),('jobs','wf_org'),('jobs','wf_phase'),('jobs','key_collect_event_id'),('jobs','key_return_event_id'),('jobs','waiting_event_id'),('contacts','notion_id'),('contacts','business'),('contacts','name'),('job_tenants','job_id'),('job_tenants','business'),('job_tenants','name'),('job_tenants','phone'),('job_tenants','email'),('quotes','notion_id'),('quotes','business'),('quotes','job_id'),('quotes','quote_number'),('quotes','status'),('quotes','copied_at'),('invoices','notion_id'),('invoices','business'),('invoices','job_id'),('invoices','invoice_number'),('invoices','invoice_type'),('invoices','status'),('invoices','paid_date'),('invoices','copied_at'),('invoices','inactive'),('contact_mutes','job_id'),('contact_mutes','kind'),('contact_mutes','value'),('job_step_log','id'),('job_step_log','job_id'),('job_step_log','business'),('job_step_log','step_key'),('job_step_log','recorded_at'),('job_step_log','deleted_at'),('invoice_audit','id'),('invoice_audit','number'),('invoice_audit','action'),('invoice_audit','at'),('job_edits','id'),('job_edits','job_id'),('job_edits','business'),('job_edits','action'),('job_edits','at'),('status_edits','id'),('status_edits','job_id'),('status_edits','business'),('status_edits','to_status'),('status_edits','at'),('billing_events','id'),('billing_events','doc_id'),('billing_events','action'),('billing_events','at'),('billing_docs','id'),('billing_docs','job_id'),('billing_docs','business'),('billing_docs','number'),('billing_docs','is_test'),('job_visits','job_id'),('job_visits','event_id'),('schema_migrations','migration_id'),('schema_migrations','checksum')) AS req(tab,col)
 WHERE NOT EXISTS(SELECT 1 FROM pg_class cl JOIN pg_namespace n ON n.oid=cl.relnamespace JOIN pg_attribute a ON a.attrelid=cl.oid
  WHERE n.nspname='platform' AND cl.relname=req.tab AND cl.relkind='r' AND a.attname=req.col AND a.attnum>0 AND NOT a.attisdropped))
 THEN RAISE EXCEPTION 'A12 required primary column missing'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['workbench_a12_state','workbench_sync_cursors','workbench_evidence_events','workbench_calendar_events','workbench_review_items']) w(tab)
 WHERE NOT EXISTS(SELECT 1 FROM pg_class cl JOIN pg_namespace n ON n.oid=cl.relnamespace JOIN pg_attribute a ON a.attrelid=cl.oid
  WHERE n.nspname='platform' AND cl.relname=w.tab AND cl.relkind='r' AND a.attname='org_id' AND a.atttypid='text'::regtype AND NOT a.attisdropped
  AND NOT EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=cl.oid)))
 THEN RAISE EXCEPTION 'A12 required workbench table missing or has existing policies'; END IF;
END $guard$;
CREATE ROLE oro_a12_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION;
CREATE ROLE oro_a12_lock_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION;
CREATE SCHEMA a12_priv;
REVOKE ALL ON SCHEMA a12_priv FROM PUBLIC;
GRANT USAGE ON SCHEMA platform,a12_priv TO oro_a12_runtime,oro_a12_lock_owner;
GRANT SELECT (notion_id,business,title,status,status_raw,address,priority,emergency,work_order_number,email_thread_id,scheduled_at,google_calendar_event_id,intro_email_status,notion_created_at,edited_at,contact_state,inactive,customer_id,wf_org,wf_phase,key_collect_event_id,key_return_event_id,waiting_event_id) ON platform.jobs TO oro_a12_runtime;
GRANT SELECT (notion_id,business,name) ON platform.contacts TO oro_a12_runtime;
GRANT SELECT (job_id,business,name,phone,email) ON platform.job_tenants TO oro_a12_runtime;
GRANT SELECT (notion_id,business,job_id,quote_number,status,copied_at) ON platform.quotes TO oro_a12_runtime;
GRANT SELECT (notion_id,business,job_id,invoice_number,invoice_type,status,paid_date,copied_at,inactive) ON platform.invoices TO oro_a12_runtime;
GRANT SELECT (job_id,kind,value) ON platform.contact_mutes TO oro_a12_runtime;
GRANT SELECT (id,job_id,business,step_key,recorded_at,deleted_at) ON platform.job_step_log TO oro_a12_runtime;
GRANT SELECT (id,number,action,at) ON platform.invoice_audit TO oro_a12_runtime;
GRANT SELECT (id,job_id,business,action,at) ON platform.job_edits TO oro_a12_runtime;
GRANT SELECT (id,job_id,business,to_status,at) ON platform.status_edits TO oro_a12_runtime;
GRANT SELECT (id,doc_id,action,at) ON platform.billing_events TO oro_a12_runtime;
GRANT SELECT (id,job_id,business,number,is_test) ON platform.billing_docs TO oro_a12_runtime;
GRANT SELECT (job_id,event_id) ON platform.job_visits TO oro_a12_runtime;
GRANT SELECT (migration_id,checksum) ON platform.schema_migrations TO oro_a12_runtime;
ALTER TABLE platform.workbench_a12_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY a12_oro_only ON platform.workbench_a12_state TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro');
GRANT SELECT,INSERT,UPDATE ON platform.workbench_a12_state TO oro_a12_runtime;
ALTER TABLE platform.workbench_sync_cursors ENABLE ROW LEVEL SECURITY;
CREATE POLICY a12_oro_only ON platform.workbench_sync_cursors TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro');
GRANT SELECT,INSERT,UPDATE ON platform.workbench_sync_cursors TO oro_a12_runtime;
ALTER TABLE platform.workbench_evidence_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY a12_oro_only ON platform.workbench_evidence_events TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro');
GRANT SELECT,INSERT,UPDATE ON platform.workbench_evidence_events TO oro_a12_runtime;
ALTER TABLE platform.workbench_calendar_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY a12_oro_only ON platform.workbench_calendar_events TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro');
GRANT SELECT,INSERT,UPDATE ON platform.workbench_calendar_events TO oro_a12_runtime;
ALTER TABLE platform.workbench_review_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY a12_oro_only ON platform.workbench_review_items TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro');
GRANT SELECT,INSERT,UPDATE ON platform.workbench_review_items TO oro_a12_runtime;
GRANT SELECT (notion_id,business,status,status_raw,edited_at,address,work_order_number,email_thread_id,inactive,wf_org,wf_phase), UPDATE (notion_id) ON platform.jobs TO oro_a12_lock_owner;
CREATE FUNCTION a12_priv.lock_job_snapshot(p_business text,p_job_id text)
RETURNS TABLE(notion_id text,business text,status text,status_raw text,edited_at timestamptz,address text,work_order_number text,email_thread_id text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function$SELECT j.notion_id,j.business,j.status,j.status_raw,j.edited_at,j.address,j.work_order_number,j.email_thread_id
FROM platform.jobs j
WHERE p_business IN ('emoro','emporo') AND j.business=p_business AND j.notion_id=p_job_id
AND coalesce(j.inactive,false)=false
AND ((j.wf_phase='legacy' AND j.wf_org IS NULL) OR (j.wf_phase='active' AND j.wf_org='oro'))
FOR SHARE OF j
$function$;
ALTER FUNCTION a12_priv.lock_job_snapshot(text,text) OWNER TO oro_a12_lock_owner;
REVOKE ALL ON FUNCTION a12_priv.lock_job_snapshot(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a12_priv.lock_job_snapshot(text,text) TO oro_a12_runtime;
SET LOCAL ROLE oro_a12_runtime;
DO $verify$ DECLARE ok boolean; BEGIN
 SELECT safe INTO ok FROM (WITH runtime_role AS (SELECT oid,rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit,rolreplication FROM pg_roles WHERE rolname=current_user),
  readcols AS (SELECT key AS tab, jsonb_array_elements_text(value) AS col FROM jsonb_each('{"jobs": ["notion_id", "business", "title", "status", "status_raw", "address", "priority", "emergency", "work_order_number", "email_thread_id", "scheduled_at", "google_calendar_event_id", "intro_email_status", "notion_created_at", "edited_at", "contact_state", "inactive", "customer_id", "wf_org", "wf_phase", "key_collect_event_id", "key_return_event_id", "waiting_event_id"], "contacts": ["notion_id", "business", "name"], "job_tenants": ["job_id", "business", "name", "phone", "email"], "quotes": ["notion_id", "business", "job_id", "quote_number", "status", "copied_at"], "invoices": ["notion_id", "business", "job_id", "invoice_number", "invoice_type", "status", "paid_date", "copied_at", "inactive"], "contact_mutes": ["job_id", "kind", "value"], "job_step_log": ["id", "job_id", "business", "step_key", "recorded_at", "deleted_at"], "invoice_audit": ["id", "number", "action", "at"], "job_edits": ["id", "job_id", "business", "action", "at"], "status_edits": ["id", "job_id", "business", "to_status", "at"], "billing_events": ["id", "doc_id", "action", "at"], "billing_docs": ["id", "job_id", "business", "number", "is_test"], "job_visits": ["job_id", "event_id"], "schema_migrations": ["migration_id", "checksum"]}'::jsonb)),
  write_tables AS (SELECT unnest(ARRAY['workbench_a12_state','workbench_sync_cursors','workbench_evidence_events','workbench_calendar_events','workbench_review_items']::text[]) AS tab),
  app_rels AS (SELECT c.oid,c.relname,c.relowner,c.relkind,c.relrowsecurity,n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\_%' ESCAPE '\' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m','f','S')),
  safe_lock AS (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner WHERE n.nspname='a12_priv' AND p.proname='lock_job_snapshot' AND pg_get_function_identity_arguments(p.oid)='p_business text, p_job_id text' AND p.prosecdef AND o.rolname='oro_a12_lock_owner' AND NOT(o.rolcanlogin OR o.rolsuper OR o.rolbypassrls OR o.rolcreaterole OR o.rolcreatedb OR o.rolinherit OR o.rolreplication) AND NOT pg_has_role(current_user,o.oid,'MEMBER') AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=o.oid OR (m.roleid=o.oid AND NOT(
 m.admin_option AND NOT m.inherit_option AND NOT m.set_option
 AND EXISTS(SELECT 1 FROM pg_roles dbowner JOIN pg_class j ON j.relowner=dbowner.oid JOIN pg_namespace pn ON pn.oid=j.relnamespace AND pn.nspowner=dbowner.oid JOIN pg_namespace helper_ns ON helper_ns.nspowner=dbowner.oid AND helper_ns.nspname='a12_priv'
 WHERE dbowner.oid=m.member AND dbowner.rolname='neondb_owner' AND pn.nspname='platform' AND j.relname='jobs' AND j.relkind='r')
 ))) AND NOT has_schema_privilege(o.oid,n.oid,'CREATE') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='f8735c1c05605c6f6e35e82cd27ce502dfe5ed2c04319d3458a607cdd586f200' AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE'))
SELECT (
  current_user='oro_a12_runtime' AND NOT r.rolcanlogin
  AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolinherit OR r.rolreplication)
  AND has_schema_privilege(current_user,'platform','USAGE')
  AND NOT has_database_privilege(current_user,current_database(),'CREATE')
  AND NOT EXISTS(SELECT 1 FROM pg_roles m WHERE m.oid<>r.oid AND pg_has_role(r.oid,m.oid,'MEMBER'))
  AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\_%' ESCAPE '\' AND n.nspname<>'information_schema' AND (n.nspowner=r.oid OR has_schema_privilege(current_user,n.oid,'CREATE')))
  AND NOT EXISTS(SELECT 1 FROM app_rels c WHERE c.relowner=r.oid)
  AND NOT EXISTS(SELECT 1 FROM app_rels c WHERE c.relkind='S' AND has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE'))
  AND NOT EXISTS(SELECT 1 FROM app_rels c WHERE c.relkind IN('r','p','v','m','f') AND
      (has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(current_user,c.oid,'REFERENCES')))
  AND NOT EXISTS(SELECT 1 FROM app_rels c WHERE c.relkind IN('r','p','v','m','f') AND NOT(c.nspname='platform' AND c.relname IN(SELECT tab FROM write_tables))
      AND has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE'))
  AND NOT EXISTS(SELECT 1 FROM app_rels c JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.relkind IN('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
      AND has_column_privilege(current_user,c.oid,a.attnum,'SELECT') AND NOT(c.nspname='platform' AND (c.relname IN(SELECT tab FROM write_tables) OR EXISTS(SELECT 1 FROM readcols p WHERE p.tab=c.relname AND p.col=a.attname))))
  AND NOT EXISTS(SELECT 1 FROM readcols p WHERE NOT EXISTS(SELECT 1 FROM app_rels c JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.nspname='platform' AND c.relname=p.tab AND a.attname=p.col AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(current_user,c.oid,a.attnum,'SELECT')))
  AND NOT EXISTS(SELECT 1 FROM write_tables w WHERE NOT EXISTS(SELECT 1 FROM app_rels c WHERE c.nspname='platform' AND c.relname=w.tab AND c.relkind IN('r','p') AND c.relrowsecurity AND has_table_privilege(current_user,c.oid,'SELECT') AND has_table_privilege(current_user,c.oid,'INSERT') AND has_table_privilege(current_user,c.oid,'UPDATE') AND
      (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)=1 AND EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='a12_oro_only' AND p.polroles=ARRAY[r.oid] AND p.polcmd='*' AND p.polpermissive AND pg_get_expr(p.polqual,c.oid)='(org_id = ''oro''::text)' AND pg_get_expr(p.polwithcheck,c.oid)='(org_id = ''oro''::text)')))
  AND (SELECT count(*) FROM safe_lock)=1
  AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT LIKE 'pg\_%' ESCAPE '\' AND n.nspname<>'information_schema' AND p.prosecdef AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE')
    AND p.oid NOT IN(SELECT oid FROM safe_lock))
) IS TRUE AS safe FROM runtime_role r) AS check_result;
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'A12 install effective privilege attestation failed'; END IF;
END $verify$;
RESET ROLE;
COMMIT;
