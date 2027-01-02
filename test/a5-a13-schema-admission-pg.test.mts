import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openIsolatedPg,isolatedPgUrl} from './isolated-pg';
import pg from 'pg';
import {runQueryTransaction} from '@/lib/platform/invoices/query-transaction';
const read=(f:string)=>readFileSync(new URL('../db/'+f,import.meta.url),'utf8');
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');

test('A5/A13 schema-only admission preserves existing permissions and rejects replay',async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:['007_platform_schedule_fields.sql','019_platform_job_times.sql','071_a11_link_persistence.sql','054_job_step_log.sql','063_schema_migration_ledger.sql']});
 const writer='admission_'+randomBytes(6).toString('hex');
 let created=false;
 try{
  await db.query('ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false');
  const prior=read('migrations/073_a12_workbench_persistence.sql');
  await db.query("SELECT platform.register_schema_migration('073_a12_workbench_persistence.sql',$1,'fixture','isolated prerequisite')",[sha(prior)]);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.n2_apply_approved='1'");
   const m=read('migrations/074_n2_authority_registry.sql');await q(m);
   await q("SELECT platform.register_schema_migration('074_n2_authority_registry.sql',$1,'fixture','isolated rehearsal')",[sha(m)]);
   await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");await q(read('drafts/078-workflow-schema-rehearsal.sql'));
  });
  await db.query(`CREATE ROLE ${writer} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);created=true;
  await db.query(`GRANT USAGE ON SCHEMA workflow_rel,platform TO ${writer}; GRANT SELECT,INSERT ON workflow_rel.calendar_intent TO ${writer}; ALTER TABLE workflow_rel.calendar_intent ENABLE ROW LEVEL SECURITY; CREATE POLICY wf_scoped ON workflow_rel.calendar_intent TO ${writer} USING(workflow_rel.writer_allowed(org_id,business,job_id)) WITH CHECK(workflow_rel.writer_allowed(org_id,business,job_id));`);
  const access=()=>db.query(`SELECT has_table_privilege('${writer}','workflow_rel.calendar_intent','SELECT') AS s,has_table_privilege('${writer}','workflow_rel.calendar_intent','INSERT') AS i,has_table_privilege('${writer}','workflow_rel.calendar_intent','UPDATE') AS u,has_table_privilege('${writer}','workflow_rel.calendar_intent','DELETE') AS d,has_table_privilege('${writer}','workflow_rel.calendar_intent','TRUNCATE') AS t`);
  const before=await access();assert.deepEqual(before,[{s:true,i:true,u:false,d:false,t:false}]);
  const install=()=>runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s'; LOCK TABLE workflow_rel.calendar_intent IN ACCESS EXCLUSIVE MODE");
   await q(`DO $check$ BEGIN IF (SELECT count(*) FROM workflow_rel.calendar_intent)<>0 OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='workflow_rel.calendar_intent'::regclass AND attnum>0 AND NOT attisdropped AND attname IN ('claimed_by','evidence_ref','provider_event_id','dispatch_plan','dispatch_sha256')) OR to_regclass('platform.archive_intents') IS NOT NULL OR to_regclass('platform.archive_events') IS NOT NULL THEN RAISE EXCEPTION 'admission requires untouched empty structures'; END IF; END $check$`);
   for(const [flag,f] of [['oro.workflow_calendar_claim_approved','drafts/079-workflow-calendar-claim.sql'],['oro.workflow_calendar_evidence_approved','drafts/082-workflow-calendar-evidence.sql'],['oro.workflow_calendar_dispatch_approved','drafts/083-workflow-calendar-dispatch.sql'],['oro.a13_isolated_approved','migrations/075_a13_archive_contract.sql'],['oro.a13_isolated_approved','drafts/081_a13_archive_filename_gate.sql']]){await q(`SET LOCAL ${flag}='1'`);await q(read(f));}
   await q('ALTER TABLE platform.archive_intents ENABLE ROW LEVEL SECURITY; ALTER TABLE platform.archive_events ENABLE ROW LEVEL SECURITY; REVOKE ALL ON platform.archive_intents,platform.archive_events FROM PUBLIC');
  });
  // Exact isolated sources used, not transformed into a production migration.
  await install();
  assert.deepEqual(await access(),before);
  assert.deepEqual(await db.query("SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid='workflow_rel.calendar_intent'::regclass AND attnum>0 AND NOT attisdropped"),[{n:13}]);
  assert.deepEqual(await db.query(`SELECT count(*)::int AS n FROM pg_class WHERE oid IN ('platform.archive_intents'::regclass,'platform.archive_events'::regclass) AND relrowsecurity AND NOT has_table_privilege('${writer}',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`),[{n:2}]);
  assert.deepEqual(await db.query('SELECT (SELECT count(*)::int FROM workflow_rel.calendar_intent) AS calendar,(SELECT count(*)::int FROM platform.archive_intents) AS intents,(SELECT count(*)::int FROM platform.archive_events) AS events'),[{calendar:0,intents:0,events:0}]);
  await assert.rejects(install(),/untouched empty structures/);
  assert.deepEqual(await access(),before);
 }finally{
  await db.close();
  if(created){const c=new pg.Client({connectionString:isolatedPgUrl()});await c.connect();try{await c.query(`DROP ROLE IF EXISTS ${writer}`);}finally{await c.end();}}
 }
});
