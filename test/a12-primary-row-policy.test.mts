import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
import pg from "pg";
import {openIsolatedPg} from "./isolated-pg";
import {primaryRowPolicySql} from "@/lib/platform/workbench/a12/runtime-principal";
import {assertA12JobCoverage} from "@/lib/platform/workbench/a12/coverage";

test("A12 actual restricted login verifies both primary RLS policies, scope and immutable lock helper",async()=>{
 const d=await openIsolatedPg({lifecycle:false});
 const rt="a12_read_"+d.schema.slice(3),lock="a12_lock_"+d.schema.slice(3);
 let pool:pg.Pool|undefined;const created:string[]=[];
 const names=(sql:string)=>sql.replaceAll("oro_a12_runtime",rt).replaceAll("oro_a12_lock_owner",lock);
 const policy=names(readFileSync(new URL("./fixtures/a12-restricted-role/a12-primary-row-policies.sql",import.meta.url),"utf8"));
 const attest=names(primaryRowPolicySql);
 try{
  assert.match(d.schema,/^a2_[a-f0-9]+$/);
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS wf_org text, ADD COLUMN IF NOT EXISTS wf_phase text DEFAULT 'legacy', ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false, ADD COLUMN IF NOT EXISTS status_raw text, ADD COLUMN IF NOT EXISTS edited_at timestamptz, ADD COLUMN IF NOT EXISTS address text, ADD COLUMN IF NOT EXISTS work_order_number text, ADD COLUMN IF NOT EXISTS email_thread_id text");
  await d.query("ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS wf_org text, ADD COLUMN IF NOT EXISTS wf_business text");
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,wf_org,wf_phase,inactive) VALUES ('a','emoro','Synthetic','Scheduled','contact_pending',NULL,'legacy',false),('b','emporo','Synthetic','Scheduled','contact_pending',NULL,'legacy',false),('c','emoro','Synthetic','Scheduled','contact_pending','oro','active',false),('d','emoro','Synthetic','Scheduled','contact_pending','other','active',false),('e','emporo','Synthetic','Scheduled','contact_pending','oro','hold',false)");
  await d.query("INSERT INTO platform.job_visits(id,job_id,position,event_id,wf_org,wf_business) VALUES ('v1','a',1,'fixture-legacy',NULL,NULL),('v2','c',1,'fixture-active','oro','emoro'),('v3','d',1,'fixture-foreign','other','emoro'),('v4','orphan',1,'fixture-orphan',NULL,NULL),('v5','c',2,'fixture-mismatch','oro','emporo')");
  const password=randomBytes(24).toString("hex");
  await d.query(`CREATE ROLE "${rt}" LOGIN PASSWORD '${password}' NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);created.push(rt);
  await d.query(`CREATE ROLE "${lock}" NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);created.push(lock);
  await d.query(`CREATE SCHEMA a12_priv; REVOKE ALL ON SCHEMA a12_priv FROM PUBLIC;
   GRANT USAGE ON SCHEMA platform,a12_priv TO "${rt}","${lock}";
   GRANT SELECT(notion_id,business,status,status_raw,edited_at,address,work_order_number,email_thread_id,inactive,wf_org,wf_phase) ON platform.jobs TO "${rt}","${lock}";
   GRANT SELECT(job_id,event_id) ON platform.job_visits TO "${rt}";
   GRANT UPDATE(notion_id) ON platform.jobs TO "${lock}";
   ALTER TABLE platform.jobs ENABLE ROW LEVEL SECURITY; ALTER TABLE platform.job_visits ENABLE ROW LEVEL SECURITY;`);
  const body=readFileSync(new URL("./fixtures/a12-restricted-role/a12-lock-function-body.sql",import.meta.url),"utf8");
  await d.query(`CREATE FUNCTION a12_priv.lock_job_snapshot(p_business text,p_job_id text)
   RETURNS TABLE(notion_id text,business text,status text,status_raw text,edited_at timestamptz,address text,work_order_number text,email_thread_id text)
   LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function$${body}$function$;
   REVOKE ALL ON FUNCTION a12_priv.lock_job_snapshot(text,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION a12_priv.lock_job_snapshot(text,text) TO "${rt}";
   ALTER FUNCTION a12_priv.lock_job_snapshot(text,text) OWNER TO "${lock}";`);
  const url=new URL(d.url);url.username=rt;url.password=password;
  pool=new pg.Pool({connectionString:url.href,max:2});pool.on("error",()=>undefined);
  const q=async(sql:string,params:unknown[]=[])=> (await pool!.query(sql,params)).rows;
  assert.deepEqual(await q(attest),[{safe:false}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM platform.jobs"),[{n:0}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM platform.job_visits"),[{n:0}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM a12_priv.lock_job_snapshot('emoro','a')"),[{n:0}]);
  await d.query(policy);
  assert.deepEqual(await q(attest),[{safe:true}]);
  assert.deepEqual(await q("SELECT notion_id FROM platform.jobs ORDER BY notion_id"),["a","b","c","e"].map(notion_id=>({notion_id})));
  assert.deepEqual(await q("SELECT event_id FROM platform.job_visits ORDER BY event_id"),[{event_id:"fixture-active"},{event_id:"fixture-legacy"}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM a12_priv.lock_job_snapshot('emoro','a')"),[{n:1}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM a12_priv.lock_job_snapshot('emporo','e')"),[{n:0}]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM a12_priv.lock_job_snapshot('emoro','d')"),[{n:0}]);
  await assert.rejects(q("UPDATE platform.jobs SET notion_id='changed' WHERE notion_id='a'"),/permission denied/);
  await d.query("ALTER POLICY a12_oro_jobs_read ON platform.jobs USING(true)");
  assert.deepEqual(await q(attest),[{safe:false}]);
  // Even if a role has the expected column grants, PUBLIC row access must fail admission.
  await d.query("CREATE POLICY unexpected_public ON platform.job_visits FOR SELECT TO PUBLIC USING(true)");
  assert.deepEqual(await q(attest),[{safe:false}]);
 }finally{
   try{if(pool)await pool.end();await d.query("DROP POLICY IF EXISTS a12_oro_jobs_read ON platform.jobs; DROP POLICY IF EXISTS a12_oro_lock_read ON platform.jobs; DROP POLICY IF EXISTS a12_oro_lock_only ON platform.jobs; DROP POLICY IF EXISTS a12_oro_visits_read ON platform.job_visits; DROP POLICY IF EXISTS unexpected_public ON platform.job_visits");for(const role of created){await d.query(`DROP OWNED BY "${role}"`);await d.query(`DROP ROLE "${role}"`)}}
   finally{await d.close()}
 }
});

test("A12 coverage requires explicit and exact evidence of removed identities",async()=>{
 const a={jobId:"a",business:"emoro"} as const,b={jobId:"b",business:"emporo"} as const;
 const rows=(value:unknown[])=>async()=>value as never[];
 const exclude={job_id:"b",business:"emporo",excluded:true};
 const check=(query:Parameters<typeof assertA12JobCoverage>[0],next:(typeof a|typeof b)[])=>assertA12JobCoverage(query,[a,b],next,"j.inactive IS FALSE");
 await assert.rejects(check(rows([]),[]),/coverage/);
 await assert.rejects(check(rows([]),[a]),/coverage/);
 await assert.rejects(check(rows([{...exclude,excluded:false}]),[a]),/coverage/);
 await assert.rejects(check(rows([{...exclude,business:"emoro"}]),[a]),/coverage/);
 await assert.rejects(check(rows([exclude,exclude]),[a]),/coverage/);
 await assert.rejects(check(rows([]),[a,a]),/coverage/);
 await check(rows([exclude]),[a]);
 await check(async()=>{throw Error("unnecessary lookup")},[a,b]);
});
