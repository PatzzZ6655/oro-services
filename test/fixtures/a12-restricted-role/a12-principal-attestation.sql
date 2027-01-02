WITH runtime_role AS (SELECT oid,rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit,rolreplication FROM pg_roles WHERE rolname=current_user),
  readcols AS (SELECT key AS tab, jsonb_array_elements_text(value) AS col FROM jsonb_each($READ_COLUMNS$::jsonb)),
  write_tables AS (SELECT unnest($WRITE_TABLES$::text[]) AS tab),
  app_rels AS (SELECT c.oid,c.relname,c.relowner,c.relkind,c.relrowsecurity,n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\_%' ESCAPE '\' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m','f','S')),
  safe_lock AS (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner WHERE n.nspname='a12_priv' AND p.proname='lock_job_snapshot' AND pg_get_function_identity_arguments(p.oid)='p_business text, p_job_id text' AND p.prosecdef AND o.rolname='oro_a12_lock_owner' AND NOT(o.rolcanlogin OR o.rolsuper OR o.rolbypassrls OR o.rolcreaterole OR o.rolcreatedb OR o.rolinherit OR o.rolreplication) AND NOT pg_has_role(current_user,o.oid,'MEMBER') AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=o.oid OR (m.roleid=o.oid AND NOT(
 m.admin_option AND NOT m.inherit_option AND NOT m.set_option
 AND EXISTS(SELECT 1 FROM pg_roles dbowner JOIN pg_class j ON j.relowner=dbowner.oid JOIN pg_namespace pn ON pn.oid=j.relnamespace AND pn.nspowner=dbowner.oid JOIN pg_namespace helper_ns ON helper_ns.nspowner=dbowner.oid AND helper_ns.nspname='a12_priv'
 WHERE dbowner.oid=m.member AND dbowner.rolname='neondb_owner' AND pn.nspname='platform' AND j.relname='jobs' AND j.relkind='r')
 ))) AND NOT has_schema_privilege(o.oid,n.oid,'CREATE') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$LOCK_BODY_SHA256$ AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE'))
SELECT (
  current_user='oro_a12_runtime' AND session_user=current_user AND r.rolcanlogin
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
) IS TRUE AS safe FROM runtime_role r;
