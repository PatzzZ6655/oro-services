import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import pg from "pg";
import {randomBytes,createHash} from "node:crypto";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction,attachPgPoolTransaction} from "@/lib/platform/invoices/query-transaction";
import type {Query} from "@/lib/jobs/queries";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {executeVisitCommand,claimCalendarIntentInTransaction,type WorkflowActor,type VisitCommand,type CalendarIntent} from "@/lib/platform/workflow/authority";
import {relationalWorkflowProof} from "./workflow-relational-store";
import {recordCalendarEvidenceInTransaction} from "@/lib/platform/workflow/calendar-evidence";

const sha=(sql:string)=>createHash("sha256").update(sql).digest("hex");

test("PG18 calendar claim is atomic, rolls back, and only one concurrent worker wins",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","019_platform_job_times.sql","071_a11_link_persistence.sql","054_job_step_log.sql","063_schema_migration_ledger.sql"]});
 const suffix=db.schema.slice(3);
 const writer="wf_writer_"+suffix;
 const pools:pg.Pool[]=[];
 try{
  await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  const prior=readFileSync(new URL("../db/migrations/073_a12_workbench_persistence.sql",import.meta.url),"utf8");
  await db.query("SELECT platform.register_schema_migration('073_a12_workbench_persistence.sql',$1,'fixture','isolated prerequisite metadata')",[sha(prior)]);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.n2_apply_approved='1'");
   const sql=readFileSync(new URL("../db/migrations/074_n2_authority_registry.sql",import.meta.url),"utf8");
   await q(sql);
   await q("SELECT platform.register_schema_migration('074_n2_authority_registry.sql',$1,'fixture','isolated rehearsal')",[sha(sql)]);
  });
  await assert.rejects(db.query(readFileSync(new URL("../db/drafts/079-workflow-calendar-claim.sql",import.meta.url),"utf8")),/approved isolated database|requires isolated 078/);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");
   await q(readFileSync(new URL("../db/drafts/078-workflow-schema-rehearsal.sql",import.meta.url),"utf8"));
  });
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_calendar_claim_approved='1'");
   await q(readFileSync(new URL("../db/drafts/079-workflow-calendar-claim.sql",import.meta.url),"utf8"));
  });

  const jobId="d".repeat(32);
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','TEST claim','In Progress','has_contact')",[jobId]);
  await transitionN2Authority(db.query,{jobId,business:"emoro",evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:0,to:"prepared"});
  await transitionN2Authority(db.query,{jobId,business:"emoro",evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:1,to:"promoted"});
  await db.query("UPDATE platform.jobs SET wf_org='oro',wf_phase='prepared',wf_authority_revision=1 WHERE notion_id=$1",[jobId]);
  await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=2 WHERE notion_id=$1",[jobId]);
  await db.query("INSERT INTO workflow_rel.work_item(org_id,business,job_id,id,description,authority,approval_ref,progress,charging,report_required) VALUES('oro','emoro',$1,'work','TEST claim work','approved','quote-v1','not_started','chargeable',false)",[jobId]);

  const password=randomBytes(24).toString("hex");
  await db.query(`CREATE ROLE "${writer}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  const url=new URL(db.url);url.username=writer;url.password=password;
  const openPool=()=>{const pool=new pg.Pool({connectionString:url.href,max:2});pool.on("error",()=>undefined);pools.push(pool);return pool;};
  const poolA=openPool(),poolB=openPool();
  await db.query(`INSERT INTO workflow_rel.writer_acl VALUES ($1,'oro','emoro',$2)`,[writer,jobId]);
  await db.query(`INSERT INTO workflow_rel.actor_acl VALUES ('fixture.staff@example.test','oro','emoro',true)`);
  await db.query(`GRANT USAGE ON SCHEMA platform,workflow_rel TO "${writer}";
   GRANT SELECT ON workflow_rel.writer_acl,workflow_rel.actor_acl,platform.job_source_alias,platform.job_source_authority,platform.job_calendar_historical_holds TO "${writer}";
   GRANT SELECT(notion_id,business,wf_org,wf_phase,wf_authority_revision,wf_case_revision), UPDATE(wf_case_revision) ON platform.jobs TO "${writer}";
   GRANT SELECT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
     INSERT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
     UPDATE(visit_date,visit_time,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence) ON platform.job_visits TO "${writer}";
   GRANT SELECT ON workflow_rel.work_item,workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
   GRANT INSERT ON workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
   GRANT UPDATE(state,claimed_by) ON workflow_rel.calendar_intent TO "${writer}";
   ALTER TABLE workflow_rel.writer_acl ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_acl_self ON workflow_rel.writer_acl TO "${writer}" USING(role_name=current_user);
   ALTER TABLE workflow_rel.actor_acl ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_actor_scoped ON workflow_rel.actor_acl TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.org_id=actor_acl.org_id AND a.business=actor_acl.business));
   ALTER TABLE platform.jobs ENABLE ROW LEVEL SECURITY;
   ALTER TABLE platform.job_visits ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_writer_jobs ON platform.jobs TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,business,notion_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,business,notion_id));
   CREATE POLICY wf_writer_visit_read ON platform.job_visits FOR SELECT TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
   CREATE POLICY wf_writer_visit_add ON platform.job_visits FOR INSERT TO "${writer}" WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
   CREATE POLICY wf_writer_visit_change ON platform.job_visits FOR UPDATE TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));`);
  for(const table of ["job_source_authority","job_source_alias","job_calendar_historical_holds"]){
   await db.query(`ALTER TABLE platform.${table} ENABLE ROW LEVEL SECURITY;
    CREATE POLICY wf_n2_writer ON platform.${table} FOR SELECT TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=${table}.job_id))`);
  }
  for(const table of ["work_item","visit_item","visit_history","receipt","calendar_intent"]){
   await db.query(`ALTER TABLE workflow_rel.${table} ENABLE ROW LEVEL SECURITY; CREATE POLICY wf_scoped ON workflow_rel.${table} TO "${writer}" USING(workflow_rel.writer_allowed(org_id,business,job_id)) WITH CHECK(workflow_rel.writer_allowed(org_id,business,job_id))`);
  }

  const queryFor=(pool:pg.Pool):Query=>attachPgPoolTransaction(async(sql,params=[])=>(await pool.query(sql,params)).rows as never[],pool);
  const storeA=relationalWorkflowProof(queryFor(poolA),writer);
  const storeB=relationalWorkflowProof(queryFor(poolB),writer);
  const actor:WorkflowActor={scope:{orgId:"oro",legalEntityId:"emoro",jobId},actorId:"fixture.staff@example.test",canEditVisit:true};
  const command=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});
  await executeVisitCommand(storeA,actor,command("add",0,{kind:"add",visitId:"visit-claim",itemIds:["work"]}));
  await executeVisitCommand(storeA,actor,command("access",1,{kind:"record_access",visitId:"visit-claim",expectedVisitRevision:0,reason:"access",evidenceRef:"call"}));
  await executeVisitCommand(storeA,actor,command("book",2,{kind:"reschedule",visitId:"visit-claim",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"agreed",reason:"booked"}));

  const read=async()=> (await db.query<{intent_id:string;state:string;claimed_by:string|null;visit_revision:number}>("SELECT intent_id,state,claimed_by,visit_revision FROM workflow_rel.calendar_intent WHERE job_id=$1",[jobId]))[0]!;
  const intent=():CalendarIntent=>({...actor.scope,intentId:"book",visitId:"visit-claim",visitRevision:2,action:"reconcile_slot",state:"pending"});

  const rolling={withLockedCase:<T,>(scope:typeof actor.scope,fn:Parameters<typeof storeA.withLockedCase<T>>[1])=>storeA.withLockedCase(scope,async tx=>{await fn(tx);throw Error("forced claim rollback");})};
  await assert.rejects(claimCalendarIntentInTransaction(rolling,actor.scope,intent(),2,"worker-rollback"),/forced claim rollback/);
  assert.equal((await read()).state,"pending");
  assert.equal((await read()).claimed_by,null);

  const committed=await claimCalendarIntentInTransaction(storeA,actor.scope,intent(),2,"worker-1");
  assert.equal(committed.state,"claimed");
  assert.equal((await read()).state,"claimed");
  assert.equal((await read()).claimed_by,"worker-1");
  await assert.rejects(claimCalendarIntentInTransaction(storeB,actor.scope,intent(),2,"worker-2"),/cannot be claimed/);
  assert.equal((await read()).claimed_by,"worker-1");

  await db.query("UPDATE workflow_rel.calendar_intent SET state='pending',claimed_by=NULL WHERE job_id=$1",[jobId]);
  const raced=await Promise.allSettled([
   claimCalendarIntentInTransaction(storeA,actor.scope,intent(),2,"race-a"),
   claimCalendarIntentInTransaction(storeB,actor.scope,intent(),2,"race-b"),
  ]);
  assert.equal(raced.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(raced.filter(r=>r.status==="rejected").length,1);
  const winner=await read();
  assert.equal(winner.state,"claimed");
  assert.ok(winner.claimed_by==="race-a"||winner.claimed_by==="race-b");

  // Install only after the legacy atomic-claim rehearsal. No production schema.
  const evidenceSql=readFileSync(new URL("../db/drafts/082-workflow-calendar-evidence.sql",import.meta.url),"utf8");
  await assert.rejects(db.query(evidenceSql),/approved isolated database/);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_calendar_evidence_approved='1'");
   await q(evidenceSql);
  });
  await db.query(`GRANT UPDATE(evidence_ref,provider_event_id) ON workflow_rel.calendar_intent TO "${writer}"`);
  const claim=winner.claimed_by!;
  const observation={intentId:"book",visitId:"visit-claim",visitRevision:2,state:"confirmed" as const,evidenceRef:"synthetic-proof",providerEventId:"synthetic-event"};
  await assert.rejects(recordCalendarEvidenceInTransaction(storeA,actor.scope,"wrong-worker",observation),/cannot be recorded/);
  await assert.rejects(recordCalendarEvidenceInTransaction(storeA,actor.scope,claim,{...observation,visitRevision:1}),/cannot be recorded/);
  await assert.rejects(recordCalendarEvidenceInTransaction(storeA,{...actor.scope,legalEntityId:"emporo"},claim,observation));
  await assert.rejects(recordCalendarEvidenceInTransaction(storeA,actor.scope,claim,{...observation,providerEventId:undefined}),/Confirm exact provider evidence/);
  const uncertainty={intentId:observation.intentId,visitId:observation.visitId,visitRevision:2,state:"uncertain" as const};
  assert.equal((await recordCalendarEvidenceInTransaction(storeA,actor.scope,claim,uncertainty)).state,"uncertain");
  assert.equal((await read()).state,"uncertain");
  await assert.rejects(db.query("UPDATE workflow_rel.calendar_intent SET state='claimed' WHERE job_id=$1",[jobId]),/cannot be replayed/);
  await assert.rejects(claimCalendarIntentInTransaction(storeB,actor.scope,intent(),2,"replay"),/cannot be claimed/);
  // Resolution of an already claimed operation is read-back only and may occur while held.
  await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=3 WHERE notion_id=$1",[jobId]);
  const raceEvidence=await Promise.all([recordCalendarEvidenceInTransaction(storeA,actor.scope,claim,observation),recordCalendarEvidenceInTransaction(storeB,actor.scope,claim,observation)]);
  assert.ok(raceEvidence.every(e=>e.state==="confirmed"&&e.providerEventId==="synthetic-event"));
  const [persisted]=await db.query<{state:string;claimed_by:string;evidence_ref:string;provider_event_id:string}>("SELECT state,claimed_by,evidence_ref,provider_event_id FROM workflow_rel.calendar_intent WHERE job_id=$1",[jobId]);
  assert.deepEqual(persisted,{state:"confirmed",claimed_by:claim,evidence_ref:"synthetic-proof",provider_event_id:"synthetic-event"});
  await assert.rejects(recordCalendarEvidenceInTransaction(storeB,actor.scope,claim,{...observation,providerEventId:"other-event"}),/cannot be overwritten/);
  await assert.rejects(recordCalendarEvidenceInTransaction(storeB,actor.scope,claim,uncertainty),/cannot be overwritten/);
  await assert.rejects(db.query("UPDATE workflow_rel.calendar_intent SET state='pending',claimed_by=NULL,evidence_ref=NULL,provider_event_id=NULL WHERE job_id=$1",[jobId]),/immutable/);

 }finally{
  for(const pool of pools)await pool.end().catch(()=>undefined);
  await db.query(`DROP ROLE IF EXISTS "${writer}"`).catch(()=>undefined);
  await db.close();
 }
});
