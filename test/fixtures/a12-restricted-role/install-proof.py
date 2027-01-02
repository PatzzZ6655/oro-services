from pathlib import Path
import os, subprocess, tempfile, shutil, secrets, socket, json, hashlib
here=Path(__file__).parent
bins=Path(os.environ.get('A12_REHEARSAL_PG_BIN','/usr/lib/postgresql/18/bin'))
share=Path(os.environ.get('A12_REHEARSAL_PG_SHARE','/usr/share/postgresql/18'))
baseenv={k:v for k,v in os.environ.items() if not k.startswith("PG")}
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
adminpw=secrets.token_hex(24);rtpw=secrets.token_hex(24);d=Path(tempfile.mkdtemp(prefix='oro-a12-principal-fixture-'));started=False;checks=[]
contract=json.loads((here/'a12-grant-contract.json').read_text());reads=contract['readColumns'];writes=contract['writeTables'];body=(here/'a12-lock-function-body.sql').read_text();hashval=hashlib.sha256(body.encode()).hexdigest()
def literal(s): return "'"+s.replace("'","''")+"'"
attest=(here/'a12-principal-attestation.sql').read_text().replace('$READ_COLUMNS$',literal(json.dumps(reads))).replace('$WRITE_TABLES$',"ARRAY["+','.join(map(literal,writes))+"]").replace('$LOCK_BODY_SHA256$',literal(hashval))
try:
 pw=d/'pw';pw.write_text(adminpw+'\n');pw.chmod(0o600)
 subprocess.run([str(bins/'initdb'),'-D',str(d/'data'),'-L',str(share),'--username=fixture_admin','--auth-host=scram-sha-256','--auth-local=trust',f'--pwfile={pw}','--no-locale'],env=baseenv,stdout=subprocess.DEVNULL,check=True)
 subprocess.run([str(bins/'pg_ctl'),'-D',str(d/'data'),'-l',str(d/'server.log'),'-o',f"-h 127.0.0.1 -p {port} -c unix_socket_directories=''",'-w','start'],env=baseenv,stdout=subprocess.DEVNULL,check=True);started=True
 def run(sql,role='fixture_admin',password=adminpw,expect=None):
  e=dict(baseenv,PGHOST='127.0.0.1',PGPORT=str(port),PGUSER=role,PGPASSWORD=password,PGDATABASE=db)
  r=subprocess.run([str(bins/'psql'),'-XqAt','-v','ON_ERROR_STOP=1'],input=sql,text=True,env=e,capture_output=True)
  if expect:assert r.returncode and expect in r.stderr,(r.returncode,r.stderr)
  else:assert not r.returncode,r.stderr
  return r.stdout.strip()
 db='postgres'
 dbname='a2_'+secrets.token_hex(16)
 run('CREATE DATABASE '+dbname)
 db=dbname
 def rt(sql,expect=None):return run(sql,'oro_a12_runtime',rtpw,expect)
 def check(name,cond):assert cond,name;checks.append(name)
 install=(here.parents[2]/'db/drafts/a12_restricted_role_rehearsal.sql').read_text()
 run("CREATE SCHEMA platform; CREATE ROLE fixture_extra_role NOLOGIN; REVOKE CREATE ON SCHEMA public FROM PUBLIC;")
 for t,cols in reads.items():
  fields=[]
  for col in cols:
   typ='boolean' if t=='jobs' and col=='inactive' else 'timestamptz' if t=='jobs' and col=='edited_at' else 'text'
   fields.append(f'{col} {typ}')
  run(f'CREATE TABLE platform.{t}('+','.join(fields)+', private_fixture_value text);')
 run("INSERT INTO platform.schema_migrations(migration_id,checksum) VALUES ('072_a11b_formal_quote_pdf.sql','synthetic-ledger-anchor');")
 run('BEGIN;'+(here.parents[2]/'db/migrations/073_a12_workbench_persistence.sql').read_text()+'COMMIT;')
 def absent():
  return run("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('oro_a12_runtime','oro_a12_lock_owner')) AND to_regnamespace('a12_priv') IS NULL AND NOT EXISTS(SELECT 1 FROM pg_policy WHERE polname='a12_oro_only');")=='t'
 def attempt(prefix,expected,name):
  run(prefix+install,expect=expected);check(name,absent())
 attempt('','A12 rehearsal isolation guard','missing opt-in fails without role, schema or policy residue')
 db='postgres'
 attempt("SET oro.a12_role_rehearsal_approved='1';",'A12 rehearsal isolation guard','non-A2 database rule denies install')
 db=dbname
 prefix="SET oro.a12_role_rehearsal_approved='1';"
 attempt(prefix+"SET neon.branch_id='fake-neon-branch';",'A12 rehearsal isolation guard','Neon-tagged session denied')
 run('ALTER TABLE platform.jobs RENAME COLUMN wf_org TO fixture_missing;')
 attempt(prefix,'A12 required primary column missing','missing required primary column aborts atomically')
 run('ALTER TABLE platform.jobs RENAME COLUMN fixture_missing TO wf_org;')
 run("CREATE POLICY fixture_existing ON platform.workbench_review_items TO PUBLIC USING(true);")
 attempt(prefix,'A12 required workbench table missing or has existing policies','existing policy prevents unexpected override')
 run('DROP POLICY fixture_existing ON platform.workbench_review_items;')
 run('GRANT SELECT ON platform.workbench_slack_parity TO PUBLIC;')
 attempt(prefix,'A12 install effective privilege attestation failed','broad PUBLIC grant triggers atomic rollback')
 run('REVOKE SELECT ON platform.workbench_slack_parity FROM PUBLIC;')
 run("INSERT INTO platform.workbench_a12_state(org_id) VALUES ('oro'),('other');")
 before=run("SELECT md5(string_agg(row_to_json(s)::text,',' ORDER BY org_id)) FROM platform.workbench_a12_state s;")
 run(prefix+install)
 check('both installed roles remain NOLOGIN, no credential',run("SELECT count(*)=2 AND bool_and(NOT rolcanlogin AND rolpassword IS NULL) FROM pg_authid WHERE rolname IN ('oro_a12_runtime','oro_a12_lock_owner');")=='t')
 check('install preserves pre-existing workbench rows exactly',before==run("SELECT md5(string_agg(row_to_json(s)::text,',' ORDER BY org_id)) FROM platform.workbench_a12_state s;"))
 run(prefix+install,expect='A12 role or helper already exists')
 check('duplicate invocation refused and existing install preserved',run("SELECT count(*)=5 FROM pg_policy WHERE polname='a12_oro_only';")=='t')
 run(f"ALTER ROLE oro_a12_runtime LOGIN PASSWORD '{rtpw}';")
 run("INSERT INTO platform.jobs(notion_id,business,status,wf_org,wf_phase,inactive) VALUES ('legacy-job','emoro','scheduled',NULL,'legacy',false),('active-job','emporo','in progress','oro','active',false),('other-job','emoro','private','other','active',false),('held-job','emoro','held','oro','hold',false),('inactive-job','emoro','closed',NULL,'legacy',true);")
 check('scoped synthetic principal accepted',rt(attest)=='t')
 check('owner principal rejected',run(attest)=='f')
 run('CREATE TABLE platform.booking_cards(first_notification_planned_at timestamptz);')
 check('A11 catalog readiness observes required field without booking-data grants',rt("SELECT EXISTS(SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='platform' AND c.relname='booking_cards' AND a.attname='first_notification_planned_at' AND a.attnum>0 AND NOT a.attisdropped AND a.atttypid='timestamp with time zone'::regtype) AND NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='platform' AND table_name='booking_cards' AND column_name='first_notification_planned_at');")=='t')
 rt('SELECT * FROM platform.booking_cards;','permission denied');checks.append('A12 readiness does not grant access to booking data')
 check('legacy ORO and active ORO scoped lock accepted',rt("SELECT (SELECT status FROM a12_priv.lock_job_snapshot('emoro','legacy-job'))='scheduled' AND (SELECT status FROM a12_priv.lock_job_snapshot('emporo','active-job'))='in progress';")=='t')
 check('other org, wrong company, held and inactive lock denied',rt("SELECT (SELECT count(*) FROM a12_priv.lock_job_snapshot('emoro','other-job'))=0 AND (SELECT count(*) FROM a12_priv.lock_job_snapshot('emporo','legacy-job'))=0 AND (SELECT count(*) FROM a12_priv.lock_job_snapshot('emoro','held-job'))=0 AND (SELECT count(*) FROM a12_priv.lock_job_snapshot('emoro','inactive-job'))=0;")=='t')
 # Mutations are confined to the disposable fixture, then reverted individually.
 def drift(name,forward,undo):
  run(forward);check(name,rt(attest)=='f');run(undo);assert rt(attest)=='t',name+' did not restore fixture'
 drift('unexpected primary private column grant rejected','GRANT SELECT(private_fixture_value) ON platform.invoices TO oro_a12_runtime;','REVOKE SELECT(private_fixture_value) ON platform.invoices FROM oro_a12_runtime;')
 drift('direct official jobs UPDATE grant rejected','GRANT UPDATE(status) ON platform.jobs TO oro_a12_runtime;','REVOKE UPDATE(status) ON platform.jobs FROM oro_a12_runtime;')
 drift('broadened PUBLIC access rejected','GRANT SELECT ON platform.workbench_slack_parity TO PUBLIC;','REVOKE SELECT ON platform.workbench_slack_parity FROM PUBLIC;')
 drift('inherited membership rejected','GRANT fixture_extra_role TO oro_a12_runtime;','REVOKE fixture_extra_role FROM oro_a12_runtime;')
 drift('lock helper role membership rejected','GRANT fixture_extra_role TO oro_a12_lock_owner;','REVOKE fixture_extra_role FROM oro_a12_lock_owner;')
 drift('missing platform schema usage rejected','REVOKE USAGE ON SCHEMA platform FROM oro_a12_runtime;','GRANT USAGE ON SCHEMA platform TO oro_a12_runtime;')
 drift('schema CREATE permission rejected','GRANT CREATE ON SCHEMA platform TO oro_a12_runtime;','REVOKE CREATE ON SCHEMA platform FROM oro_a12_runtime;')
 drift('missing required column grant rejected','REVOKE SELECT(wf_org) ON platform.jobs FROM oro_a12_runtime;','GRANT SELECT(wf_org) ON platform.jobs TO oro_a12_runtime;')
 drift('missing workbench operation grant rejected','REVOKE UPDATE ON platform.workbench_review_items FROM oro_a12_runtime;','GRANT UPDATE ON platform.workbench_review_items TO oro_a12_runtime;')
 drift('disabled row security rejected','ALTER TABLE platform.workbench_sync_cursors DISABLE ROW LEVEL SECURITY;','ALTER TABLE platform.workbench_sync_cursors ENABLE ROW LEVEL SECURITY;')
 drift('additional unsafe permissive RLS policy rejected',"CREATE POLICY extra ON platform.workbench_review_items TO PUBLIC USING(true);",'DROP POLICY extra ON platform.workbench_review_items;')
 drift('inherited unauthorized security definer executable rejected',"CREATE FUNCTION platform.fixture_extra() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;",'DROP FUNCTION platform.fixture_extra();')
 drift('changed lock function search path rejected',"ALTER FUNCTION a12_priv.lock_job_snapshot(text,text) SET search_path=public;","ALTER FUNCTION a12_priv.lock_job_snapshot(text,text) SET search_path=pg_catalog,pg_temp;")
 drift('missing lock EXECUTE denied','REVOKE EXECUTE ON FUNCTION a12_priv.lock_job_snapshot(text,text) FROM oro_a12_runtime;','GRANT EXECUTE ON FUNCTION a12_priv.lock_job_snapshot(text,text) TO oro_a12_runtime;')
 # Replace the body in place (same digest must no longer attest), and restore exact source.
 prefix='CREATE OR REPLACE FUNCTION a12_priv.lock_job_snapshot(p_business text,p_job_id text) RETURNS TABLE(notion_id text,business text,status text,status_raw text,edited_at timestamptz,address text,work_order_number text,email_thread_id text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function$'
 drift('lock function source drift rejected',prefix+body+' -- fixture drift\n$function$;',prefix+body+'$function$;')
 check('final scoped baseline remains accepted',rt(attest)=='t')
 run('ALTER ROLE oro_a12_runtime NOLOGIN PASSWORD NULL;')
 check('temporary login removed and password cleared',run("SELECT NOT rolcanlogin AND rolpassword IS NULL FROM pg_authid WHERE rolname='oro_a12_runtime';")=='t')
 for name in checks: print('PASS',name)
 print(f'{len(checks)}/{len(checks)} isolated PG18 attestations passed; exact 073 tables, synthetic primary-column fixture. Not production schema or full app CI.')
finally:
 if started:subprocess.run([str(bins/'pg_ctl'),'-D',str(d/'data'),'-m','fast','-w','stop'],env=baseenv,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 shutil.rmtree(d)
