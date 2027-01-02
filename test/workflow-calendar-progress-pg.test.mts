import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import pg from "pg";
import {randomBytes,createHash} from "node:crypto";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction,attachPgPoolTransaction} from "@/lib/platform/invoices/query-transaction";
import type {Query} from "@/lib/jobs/queries";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {executeVisitCommand,claimCalendarIntent,claimCalendarIntentInTransaction,calendarRevisionForVisit,type WorkflowActor,type VisitCommand,type CalendarIntent} from "@/lib/platform/workflow/authority";
import {createWorkflowSchedulePost} from "@/lib/platform/workflow/schedule-http";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
import {projectWorkCase,type CaseFacts} from "@/lib/platform/workflow/work-scope";
import {loadScopedWorkCase} from "@/lib/platform/workflow/relational-store";
import {relationalWorkflowProof} from "./workflow-relational-store";

const sha=(sql:string)=>createHash("sha256").update(sql).digest("hex");

test("PG18 calendar revision survives attendance and on-site no-access stays unsent",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","019_platform_job_times.sql","071_a11_link_persistence.sql","054_job_step_log.sql","063_schema_migration_ledger.sql"]});
 const suffix=db.schema.slice(3);
 const writer="wf_writer_"+suffix;
 const pools=new Map<string,pg.Pool>();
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
  const schema=readFileSync(new URL("../db/drafts/078-workflow-schema-rehearsal.sql",import.meta.url),"utf8");
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");
   await q(schema);
  });
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_calendar_claim_approved='1'");
   await q(readFileSync(new URL("../db/drafts/079-workflow-calendar-claim.sql",import.meta.url),"utf8"));
  });

  const progressJob="a".repeat(32),moveJob="b".repeat(32),missJob="c".repeat(32);
  for(const [id,title] of [[progressJob,"TEST progress"],[moveJob,"TEST reschedule progress"],[missJob,"TEST on site no access"]] as const){
   await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro',$2,'In Progress','has_contact')",[id,title]);
   await transitionN2Authority(db.query,{jobId:id,business:"emoro",evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:0,to:"prepared"});
   await transitionN2Authority(db.query,{jobId:id,business:"emoro",evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:1,to:"promoted"});
   await db.query("UPDATE platform.jobs SET wf_org='oro',wf_phase='prepared',wf_authority_revision=1 WHERE notion_id=$1",[id]);
   await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=2 WHERE notion_id=$1",[id]);
   await db.query("INSERT INTO workflow_rel.work_item(org_id,business,job_id,id,description,authority,approval_ref,progress,charging,report_required) VALUES('oro','emoro',$1,'work','TEST remaining work','approved','quote-v1','not_started','chargeable',false)",[id]);
  }

  const password=randomBytes(24).toString("hex");
  await db.query(`CREATE ROLE "${writer}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  const url=new URL(db.url);url.username=writer;url.password=password;
  const pool=new pg.Pool({connectionString:url.href,max:4});pool.on("error",()=>undefined);pools.set(writer,pool);
  await db.query(`INSERT INTO workflow_rel.writer_acl VALUES ($1,'oro','emoro',$2),($1,'oro','emoro',$3),($1,'oro','emoro',$4)`,[writer,progressJob,moveJob,missJob]);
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

  const writerQuery:Query=attachPgPoolTransaction(async(sql,params=[])=>(await pool.query(sql,params)).rows as never[],pool);
  const store=relationalWorkflowProof(writerQuery,writer);
  const actor=(jobId:string):WorkflowActor=>({scope:{orgId:"oro",legalEntityId:"emoro",jobId},actorId:"fixture.staff@example.test",canEditVisit:true});
  const command=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});
  const intents=async(jobId:string)=> (await db.query<CalendarIntent & {intent_id:string;visit_id:string;visit_revision:number}>(
   "SELECT intent_id,visit_id,visit_revision,action,state FROM workflow_rel.calendar_intent WHERE job_id=$1 ORDER BY visit_revision,intent_id",[jobId]
  )).map(r=>({orgId:"oro",legalEntityId:"emoro",jobId,intentId:r.intent_id,visitId:r.visit_id,visitRevision:r.visit_revision,action:r.action,state:r.state}));

  const bookVisit=async(jobId:string,visitId:string)=>{
   await executeVisitCommand(store,actor(jobId),command(jobId+"-add",0,{kind:"add",visitId,itemIds:["work"]}));
   await executeVisitCommand(store,actor(jobId),command(jobId+"-access",1,{kind:"record_access",visitId,expectedVisitRevision:0,reason:"access",evidenceRef:"call"}));
   await executeVisitCommand(store,actor(jobId),command(jobId+"-book",2,{kind:"reschedule",visitId,expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"agreed",reason:"booked"}));
  };

  await bookVisit(progressJob,"visit-progress");
  let rows=await intents(progressJob);
  assert.equal(rows.length,1);
  assert.equal(rows[0]?.visitRevision,2);
  await executeVisitCommand(store,actor(progressJob),command("depart-p",3,{kind:"depart",visitId:"visit-progress",expectedVisitRevision:2,reason:"left"}));
  const afterDepart=await db.query<{wf_revision:number;wf_status:string}>("SELECT wf_revision,wf_status FROM platform.job_visits WHERE id='visit-progress'");
  assert.equal(afterDepart[0]?.wf_revision,3);
  assert.equal(afterDepart[0]?.wf_status,"departed");
  rows=await intents(progressJob);
  assert.equal(rows.length,1);
  assert.equal(calendarRevisionForVisit(rows,"visit-progress"),2);
  assert.equal(rows[0]?.state,"pending");
  assert.throws(()=>claimCalendarIntent(rows[0]!,actor(progressJob).scope,3,"omitted",undefined as unknown as CalendarIntent[]),/cannot be claimed/);
  await executeVisitCommand(store,actor(progressJob),command("arrive-p",4,{kind:"arrive",visitId:"visit-progress",expectedVisitRevision:3,reason:"arrived"}));
  await executeVisitCommand(store,actor(progressJob),command("complete-p",5,{kind:"complete",visitId:"visit-progress",expectedVisitRevision:4,reason:"done"}));
  rows=await intents(progressJob);
  assert.equal(rows.length,1);
  assert.equal(rows.filter(i=>i.action==="reconcile_slot").length,1);
  assert.equal((await claimCalendarIntentInTransaction(store,actor(progressJob).scope,rows[0]!,5,"claim-complete")).state,"claimed");
  await assert.rejects(claimCalendarIntentInTransaction(store,actor(progressJob).scope,rows[0]!,5,"claim-again"),/cannot be claimed/);

  await bookVisit(moveJob,"visit-move");
  await executeVisitCommand(store,actor(moveJob),command("move",3,{kind:"reschedule",visitId:"visit-move",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:true,appointmentEvidenceRef:"moved",reason:"moved"}));
  await executeVisitCommand(store,actor(moveJob),command("depart-m",4,{kind:"depart",visitId:"visit-move",expectedVisitRevision:3,reason:"left"}));
  await executeVisitCommand(store,actor(moveJob),command("arrive-m",5,{kind:"arrive",visitId:"visit-move",expectedVisitRevision:4,reason:"arrived"}));
  await executeVisitCommand(store,actor(moveJob),command("complete-m",6,{kind:"complete",visitId:"visit-move",expectedVisitRevision:5,reason:"done"}));
  rows=await intents(moveJob);
  assert.equal(rows.length,2);
  assert.equal(rows.filter(i=>i.action==="reconcile_slot").length,2);
  assert.equal(calendarRevisionForVisit(rows,"visit-move"),3);
  assert.throws(()=>claimCalendarIntent(rows[0]!,actor(moveJob).scope,6,"stale",rows),/cannot be claimed/);
  assert.equal((await claimCalendarIntentInTransaction(store,actor(moveJob).scope,{...rows[1]!,state:"pending"},6,"latest")).state,"claimed");
  await assert.rejects(claimCalendarIntentInTransaction(store,actor(moveJob).scope,{...rows[1]!,state:"pending"},6,"latest-again"),/cannot be claimed/);
  const movedVisit=await db.query<{visit_date:string;visit_time:string}>("SELECT visit_date,visit_time FROM platform.job_visits WHERE id='visit-move'");
  assert.equal(movedVisit[0]?.visit_date,"2027-01-06");
  assert.equal(movedVisit[0]?.visit_time,"14:30");

  process.env.JOBS_SESSION_SECRET="fixture-secret-isolated-only";
  process.env.JOBS_ALLOWED_EMAILS="fixture.staff@example.test";
  const cookie=JOBS_COOKIE+"="+await signJobsSession("fixture.staff@example.test");
  const post=createWorkflowSchedulePost({store,resolveActor:async(email,business,jobId)=>email==="fixture.staff@example.test"&&business==="emoro"&&jobId===missJob?actor(missJob):null});
  const request=(body:unknown)=>new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{cookie,origin:"https://fixture.example.test","content-type":"application/json"},body:JSON.stringify(body)});
  const http=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"])=>({mode:"workflow",business:"emoro",jobId:missJob,notify:false,intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});
  for(const body of [
   http("miss-add",0,{kind:"add",visitId:"visit-miss",itemIds:["work"]}),
   http("miss-access",1,{kind:"record_access",visitId:"visit-miss",expectedVisitRevision:0,reason:"access",evidenceRef:"call"}),
   http("miss-book",2,{kind:"reschedule",visitId:"visit-miss",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"agreed",reason:"booked"}),
   http("miss-depart",3,{kind:"depart",visitId:"visit-miss",expectedVisitRevision:2,reason:"left"}),
   http("miss-arrive",4,{kind:"arrive",visitId:"visit-miss",expectedVisitRevision:3,reason:"arrived"}),
   http("miss-no-access",5,{kind:"record_no_access",visitId:"visit-miss",expectedVisitRevision:4,reason:"key did not fit"}),
  ]){
   const response=await post(request(body));
   assert.equal(response.status,200);
   const payload=await response.json();
   assert.equal(payload.sends,false);
   assert.equal(payload.mailed,false);
  }
  const loaded=await loadScopedWorkCase(db.query,{orgId:"oro",legalEntityId:"emoro",jobId:missJob});
  const facts:CaseFacts=loaded.facts;
  assert.equal(facts.visits[0]?.status,"no_access");
  assert.equal(facts.items[0]?.progress,"not_started");
  assert.equal(projectWorkCase(facts,facts.identity).next,"book_visit");
  rows=await intents(missJob);
  assert.equal(rows.at(-1)?.action,"remove_slot");
  assert.equal(rows.filter(i=>i.action==="reconcile_slot").length,1);
 }finally{
  for(const pool of pools.values())await pool.end().catch(()=>undefined);
  await db.query(`DROP ROLE IF EXISTS "${writer}"`).catch(()=>undefined);
  await db.close();
 }
});
