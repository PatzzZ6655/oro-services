from pathlib import Path
import os,subprocess,tempfile,shutil,secrets,socket,json,hashlib
here=Path(__file__).resolve().parent
bin=Path(os.environ.get('A12_REHEARSAL_PG_BIN','/usr/lib/postgresql/18/bin'));share=Path(os.environ.get('A12_REHEARSAL_PG_SHARE','/usr/share/postgresql/18'));env={k:v for k,v in os.environ.items() if not k.startswith('PG')}
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
d=Path(tempfile.mkdtemp(prefix='a12-bootstrap-'));db='a2_'+secrets.token_hex(16);password=secrets.token_hex(24);ownerpw=secrets.token_hex(24);started=False
try:
 pw=d/'pw';pw.write_text(password+'\n');pw.chmod(0o600)
 subprocess.run([str(bin/'initdb'),'-D',str(d/'data'),'-L',str(share),'--username=fixture_root','--auth-host=scram-sha-256','--auth-local=trust',f'--pwfile={pw}','--no-locale'],env=env,stdout=subprocess.DEVNULL,check=True)
 subprocess.run([str(bin/'pg_ctl'),'-D',str(d/'data'),'-l',str(d/'server.log'),'-o',f"-h 127.0.0.1 -p {port} -c unix_socket_directories=''",'-w','start'],env=env,stdout=subprocess.DEVNULL,check=True);started=True
 def q(sql,role='fixture_root',pwd=password,dbname=db,fail=None):
  e=dict(env,PGHOST='127.0.0.1',PGPORT=str(port),PGUSER=role,PGPASSWORD=pwd,PGDATABASE=dbname)
  r=subprocess.run([str(bin/'psql'),'-XqAt','-v','ON_ERROR_STOP=1'],input=sql,text=True,env=e,capture_output=True)
  if fail:assert r.returncode and fail in r.stderr,r.stderr
  else:assert not r.returncode,r.stderr
  return r.stdout.strip()
 q(f"CREATE ROLE neondb_owner LOGIN CREATEROLE NOSUPERUSER NOINHERIT PASSWORD '{ownerpw}';",dbname='postgres')
 q('CREATE DATABASE '+db+' OWNER neondb_owner',dbname='postgres')
 def admin(sql,fail=None):return q(sql,'neondb_owner',ownerpw,fail=fail)
 c=json.loads((here/"a12-grant-contract.json").read_text());reads=c["readColumns"];writes=c["writeTables"];body=(here/"a12-lock-function-body.sql").read_text()
 admin("CREATE SCHEMA platform")
 for t,cols in reads.items():
  fs=[]
  for col in cols:
   typ="boolean" if t=="jobs" and col=="inactive" else "timestamptz" if t=="jobs" and col=="edited_at" else "text"
   fs.append(f"{col} {typ}")
  admin(f"CREATE TABLE platform.{t}("+",".join(fs)+", private_fixture_value text);")
 admin("INSERT INTO platform.schema_migrations(migration_id,checksum) VALUES ('072_a11b_formal_quote_pdf.sql','fixture-anchor');")
 admin("BEGIN;"+(here.parents[2]/"db/migrations/073_a12_workbench_persistence.sql").read_text()+"COMMIT;")
 admin("CREATE ROLE oro_a12_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION;CREATE ROLE oro_a12_lock_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION;CREATE SCHEMA a12_priv;REVOKE ALL ON SCHEMA a12_priv FROM PUBLIC;GRANT USAGE ON SCHEMA platform,a12_priv TO oro_a12_runtime,oro_a12_lock_owner;")
 for t,cols in reads.items(): admin("GRANT SELECT ("+",".join(cols)+f") ON platform.{t} TO oro_a12_runtime;")
 for t in writes:admin(f"ALTER TABLE platform.{t} ENABLE ROW LEVEL SECURITY; CREATE POLICY a12_oro_only ON platform.{t} TO oro_a12_runtime USING(org_id='oro') WITH CHECK(org_id='oro'); GRANT SELECT,INSERT,UPDATE ON platform.{t} TO oro_a12_runtime;")
 cols=['notion_id','business','status','status_raw','edited_at','address','work_order_number','email_thread_id','inactive','wf_org','wf_phase']
 admin(f"GRANT SELECT ({','.join(cols)}), UPDATE(notion_id) ON platform.jobs TO oro_a12_lock_owner;CREATE FUNCTION a12_priv.lock_job_snapshot(p_business text,p_job_id text) RETURNS TABLE(notion_id text,business text,status text,status_raw text,edited_at timestamptz,address text,work_order_number text,email_thread_id text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function${body}$function$; REVOKE ALL ON FUNCTION a12_priv.lock_job_snapshot(text,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION a12_priv.lock_job_snapshot(text,text) TO oro_a12_runtime;")
 admin("GRANT oro_a12_lock_owner TO CURRENT_USER WITH SET TRUE;GRANT CREATE ON SCHEMA a12_priv TO oro_a12_lock_owner;ALTER FUNCTION a12_priv.lock_job_snapshot(text,text) OWNER TO oro_a12_lock_owner;REVOKE CREATE ON SCHEMA a12_priv FROM oro_a12_lock_owner;REVOKE oro_a12_lock_owner FROM CURRENT_USER;")
 rtpassword=secrets.token_hex(24);admin(f"ALTER ROLE oro_a12_runtime LOGIN PASSWORD '{rtpassword}';")
 def literal(s):return "'"+s.replace("'","''")+"'"
 def compile(path):
  return (here/path).read_text().replace("$READ_COLUMNS$",literal(json.dumps(reads))).replace("$WRITE_TABLES$","ARRAY["+",".join(map(literal,writes))+"]").replace("$LOCK_BODY_SHA256$",literal(hashlib.sha256(body.encode()).hexdigest()))
 new=compile("a12-principal-attestation.sql");assert "AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=o.oid OR (m.roleid=o.oid AND NOT(\n m.admin_option AND NOT m.inherit_option AND NOT m.set_option\n AND EXISTS(SELECT 1 FROM pg_roles dbowner JOIN pg_class j ON j.relowner=dbowner.oid JOIN pg_namespace pn ON pn.oid=j.relnamespace AND pn.nspowner=dbowner.oid JOIN pg_namespace helper_ns ON helper_ns.nspowner=dbowner.oid AND helper_ns.nspname='a12_priv'\n WHERE dbowner.oid=m.member AND dbowner.rolname='neondb_owner' AND pn.nspname='platform' AND j.relname='jobs' AND j.relkind='r')\n ))) AND NOT has_schema_privilege(o.oid,n.oid,'CREATE')" in new;old=new.replace("AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=o.oid OR (m.roleid=o.oid AND NOT(\n m.admin_option AND NOT m.inherit_option AND NOT m.set_option\n AND EXISTS(SELECT 1 FROM pg_roles dbowner JOIN pg_class j ON j.relowner=dbowner.oid JOIN pg_namespace pn ON pn.oid=j.relnamespace AND pn.nspowner=dbowner.oid JOIN pg_namespace helper_ns ON helper_ns.nspowner=dbowner.oid AND helper_ns.nspname='a12_priv'\n WHERE dbowner.oid=m.member AND dbowner.rolname='neondb_owner' AND pn.nspname='platform' AND j.relname='jobs' AND j.relkind='r')\n ))) AND NOT has_schema_privilege(o.oid,n.oid,'CREATE')",'AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.roleid=o.oid OR m.member=o.oid)')
 def rt(sql):return q(sql,"oro_a12_runtime",rtpassword)
 assert rt(old)=="f";print("PASS current attestation rejects inevitable creator ADMIN-only edge")
 assert rt(new)=="t";print("PASS draft accepts ONLY current existing table/schema owner ADMIN-only edge")
 admin("INSERT INTO platform.jobs(notion_id,business,status,wf_org,wf_phase,inactive) VALUES ('synthetic','emoro','scheduled',NULL,'legacy',false);")
 assert rt("SELECT status FROM a12_priv.lock_job_snapshot('emoro','synthetic')")=="scheduled";print("PASS function locks existing permitted job")
 q("SELECT pg_has_role('oro_a12_runtime','oro_a12_lock_owner','SET')")
 q("GRANT oro_a12_lock_owner TO oro_a12_runtime;")
 assert rt(new)=="f";q("REVOKE oro_a12_lock_owner FROM oro_a12_runtime;");assert rt(new)=="t";print("PASS runtime helper membership blocked")
 admin("GRANT oro_a12_lock_owner TO CURRENT_USER WITH SET TRUE")
 assert rt(new)=="f";admin("REVOKE oro_a12_lock_owner FROM CURRENT_USER;");assert rt(new)=="t";print("PASS temporary owner SET permission blocked until removed")
 q("CREATE ROLE outsider NOLOGIN;GRANT oro_a12_lock_owner TO outsider WITH ADMIN TRUE, INHERIT FALSE, SET FALSE")
 assert rt(new)=="f";q("REVOKE oro_a12_lock_owner FROM outsider;");assert rt(new)=="t";print("PASS any other ADMIN-only member denied")
 q("GRANT CREATE ON SCHEMA a12_priv TO oro_a12_lock_owner;");assert rt(new)=="f";q("REVOKE CREATE ON SCHEMA a12_priv FROM oro_a12_lock_owner;");assert rt(new)=="t";print("PASS helper DDL denied")
 print("7/7 non-superuser PG18 principal proof; current runtime attestation needs targeted change, no production modifications")
finally:
 if started:subprocess.run([str(bin/'pg_ctl'),'-D',str(d/'data'),'-m','fast','-w','stop'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 shutil.rmtree(d)
