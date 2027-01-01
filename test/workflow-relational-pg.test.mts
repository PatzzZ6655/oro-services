import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import pg from "pg";
import {randomBytes,createHash} from "node:crypto";
import {openIsolatedPg,isolatedPgUrl} from "./isolated-pg";
import {runQueryTransaction,attachPgPoolTransaction} from "@/lib/platform/invoices/query-transaction";
import type {Query} from "@/lib/jobs/queries";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {executeVisitCommand,type WorkflowActor,type VisitCommand} from "@/lib/platform/workflow/authority";
import {createWorkflowSchedulePost} from "@/lib/platform/workflow/schedule-http";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
import {attestWorkflowPrincipal,attestWorkflowActor,resolveWorkflowActor} from "@/lib/platform/workflow/runtime-principal";
import {jobNextView,jobsToDo,deskStepItems,jobStepLinks} from "@/lib/jobs-app/next-step";
import {workbenchNextStepLabel} from "@/lib/platform/workbench/job-facade";
import {readWorkflowDisplay} from "@/lib/platform/workflow/runtime-read";
import {workflowFenceInstalled,legacyWorkflowHeld,assertLegacyWorkflowEvent} from "@/lib/platform/workflow/legacy-fence";
import {applyCalendarPlan} from "@/lib/platform/calendar/write";
import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import * as workflowRuntime from "@/lib/platform/workflow/runtime";
import {relationalWorkflowProof} from "./workflow-relational-store";
test("real relational workflow: existing canonical jobs and visits, scoped non-owner writers, historical hold and authenticated appointment",async t=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","019_platform_job_times.sql","071_a11_link_persistence.sql","054_job_step_log.sql","063_schema_migration_ledger.sql"]});
 const suffix=db.schema.slice(3);assert.match(suffix,/^[a-f0-9]{32}$/);
 const legacy="wf_legacy_"+suffix,writer="wf_writer_"+suffix;
 const roles:string[]=[];
 const pools=new Map<string,pg.Pool>();
 try {
  // Use the exact registered N2 formal migration in disposable CI only.
  await db.query("ALTER TABLE platform.jobs ADD COLUMN inactive boolean DEFAULT false");
  const prior=readFileSync(new URL("../db/migrations/073_a12_workbench_persistence.sql",import.meta.url),"utf8");
  await db.query("SELECT platform.register_schema_migration('073_a12_workbench_persistence.sql',$1,'fixture','isolated prerequisite metadata')",[createHash("sha256").update(prior).digest("hex")]);
  await runQueryTransaction(db.query,async q=>{await q("SET LOCAL oro.n2_apply_approved='1'");const sql=readFileSync(new URL("../db/migrations/074_n2_authority_registry.sql",import.meta.url),"utf8");await q(sql);await q("SELECT platform.register_schema_migration('074_n2_authority_registry.sql',$1,'fixture','isolated rehearsal')",[createHash("sha256").update(sql).digest("hex")])});

  const id="a".repeat(32),alias="b".repeat(32),other="c".repeat(32),historical="d".repeat(32);
  const scope={orgId:"fixture-org",legalEntityId:"emoro",jobId:id};
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','Synthetic','New Work Order','has_contact'),($2,'emporo','Unrelated','New Work Order','has_contact'),($3,'emoro','Historical','Complete','has_contact')",[id,other,historical]);
  await db.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time,event_id) VALUES('historical-v',$1,1,'2026-12-01','09:00','historical-event'),('unrelated-v',$2,1,'2027-01-02','10:00','unrelated-event')",[historical,other]);
  await db.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,paid_date,amount_ex_gst) VALUES('fixture-invoice','emoro','FIXTURE-INV',$1,'Paid','2026-12-02',250)",[id]);
  await db.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,quoted_amount_ex_gst) VALUES('fixture-quote','emoro','FIXTURE-Q',$1,'Accepted',250)",[id]);
  await db.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('fixture-original','emoro','invoice','fixture-invoice','original PDF','fictional-pdf')"); 
  const financialBefore=await Promise.all(["invoices","quotes","documents"].map(table=>db.query(`SELECT * FROM platform.${table} ORDER BY 1`)));
  const n2={jobId:id,business:"emoro" as const,evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[alias]};
  await transitionN2Authority(db.query,{...n2,expectedRevision:0,to:"prepared"});
  await transitionN2Authority(db.query,{...n2,aliases:[],expectedRevision:1,to:"promoted"});
  const schema=readFileSync(new URL("../db/drafts/078-workflow-schema-rehearsal.sql",import.meta.url),"utf8");
  const legacyJobs=await db.query("SELECT to_jsonb(j) AS row FROM platform.jobs j ORDER BY notion_id");
  const legacyVisits=await db.query("SELECT to_jsonb(v) AS row FROM platform.job_visits v ORDER BY id");
  await assert.rejects(db.query(schema),/requires approved isolated database/);
  assert.equal((await db.query<{exists:boolean}>("SELECT to_regnamespace('workflow_rel') IS NOT NULL AS exists"))[0]?.exists,false);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");
   await q(schema);
   await q("SELECT platform.register_schema_migration('078-workflow-schema-rehearsal.sql',$1,'fixture','isolated schema rehearsal only')",[createHash("sha256").update(schema).digest("hex")]);
  });
  assert.deepEqual(await db.query("SELECT to_jsonb(j)-ARRAY['wf_org','wf_phase','wf_authority_revision','wf_case_revision'] AS row FROM platform.jobs j ORDER BY notion_id"),legacyJobs);
  assert.deepEqual(await db.query("SELECT to_jsonb(v)-ARRAY['wf_org','wf_business','wf_status','wf_revision','wf_access','wf_access_evidence','wf_appointment_evidence'] AS row FROM platform.job_visits v ORDER BY id"),legacyVisits);
  assert.equal((await db.query<{n:number}>("SELECT count(*)::int AS n FROM platform.jobs WHERE wf_phase<>'legacy'"))[0]?.n,0);
  for(const table of ["work_item","visit_item","visit_history","receipt","calendar_intent","writer_acl","actor_acl"]){
   assert.equal((await db.query<{n:number}>(`SELECT count(*)::int AS n FROM workflow_rel.${table}`))[0]?.n,0);
  }
  await assert.rejects(runQueryTransaction(db.query,async q=>{await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");await q(schema)}),/existing or partial workflow schema/);
  await db.query("UPDATE platform.jobs SET wf_org=$2,wf_phase='prepared',wf_authority_revision=1 WHERE notion_id=$1",[id,scope.orgId]);
  await db.query("UPDATE platform.jobs SET wf_org=$2,wf_phase='prepared',wf_authority_revision=1 WHERE notion_id=$1",[historical,scope.orgId]);
  await assert.rejects(db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=2 WHERE notion_id=$1",[historical]),/historical visits require explicit classification/);
  await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=2 WHERE notion_id=$1",[historical]);
  const historicalBefore=await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[historical]);
  const unrelatedBefore=await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[other]);
  await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=2 WHERE notion_id=$1",[id]);
  await db.query("INSERT INTO workflow_rel.work_item(org_id,business,job_id,id,description,authority,approval_ref,progress,charging,report_required) VALUES($1,'emoro',$2,'repair','Fictional work','approved','fixture approval','in_progress','no_charge',false)",[scope.orgId,id]);
  // Cluster-global role names are random per fixture database; always drop after DB cleanup.
  for(const role of [legacy,writer]){
   const password=randomBytes(24).toString("hex");
   await db.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
   roles.push(role);
   const url=new URL(db.url);url.username=role;url.password=password;
   const pool=new pg.Pool({connectionString:url.href,max:3});pool.on("error",()=>undefined);pools.set(role,pool);
  }
  await db.query("INSERT INTO workflow_rel.writer_acl VALUES($1,$2,'emoro',$3)",[writer,scope.orgId,id]);
  await db.query("INSERT INTO workflow_rel.actor_acl VALUES($1,$2,'emoro',true)",["fixture@example.test",scope.orgId]);
  await db.query(`GRANT USAGE ON SCHEMA platform,workflow_rel TO "${legacy}","${writer}";
   GRANT SELECT ON workflow_rel.writer_acl,platform.job_source_alias,platform.job_source_authority,platform.job_calendar_historical_holds TO "${legacy}","${writer}";
   GRANT SELECT ON platform.jobs,platform.job_visits TO "${legacy}";
   GRANT INSERT(id,job_id,position,visit_date,visit_time,place,event_id), UPDATE(job_id,visit_date,visit_time,event_id), DELETE ON platform.job_visits TO "${legacy}";
   GRANT UPDATE(status,scheduled_at,completed_at,departed_at,title,google_calendar_event_id,waiting_event_id) ON platform.jobs TO "${legacy}";
   GRANT SELECT,INSERT,UPDATE,DELETE ON platform.departures,platform.leaves,platform.booking_cards,platform.job_step_log TO "${legacy}";
   GRANT SELECT ON platform.booking_reschedule_requests TO "${legacy}";
   GRANT SELECT(notion_id,business,wf_org,wf_phase,wf_authority_revision,wf_case_revision), UPDATE(wf_case_revision) ON platform.jobs TO "${writer}";
   GRANT SELECT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
     INSERT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
     UPDATE(visit_date,visit_time,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence) ON platform.job_visits TO "${writer}";
   GRANT SELECT ON workflow_rel.work_item,workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
   GRANT INSERT ON workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
   ALTER TABLE workflow_rel.writer_acl ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_acl_self ON workflow_rel.writer_acl TO "${legacy}","${writer}" USING(role_name=current_user);
   GRANT SELECT ON workflow_rel.actor_acl TO "${writer}";
   ALTER TABLE workflow_rel.actor_acl ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_actor_scoped ON workflow_rel.actor_acl TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.org_id=actor_acl.org_id AND a.business=actor_acl.business));
   ALTER TABLE platform.jobs ENABLE ROW LEVEL SECURITY; ALTER TABLE platform.job_visits ENABLE ROW LEVEL SECURITY;
   CREATE POLICY wf_legacy_jobs ON platform.jobs TO "${legacy}" USING(true) WITH CHECK(true);
   CREATE POLICY wf_legacy_visits ON platform.job_visits TO "${legacy}" USING(true) WITH CHECK(true);
   CREATE POLICY wf_writer_jobs ON platform.jobs TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,business,notion_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,business,notion_id));
   CREATE POLICY wf_writer_visit_read ON platform.job_visits FOR SELECT TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id) OR (wf_org IS NULL AND EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=job_visits.job_id)));
   CREATE POLICY wf_writer_visit_add ON platform.job_visits FOR INSERT TO "${writer}" WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
   CREATE POLICY wf_writer_visit_change ON platform.job_visits FOR UPDATE TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));`);
  for(const table of ["job_source_authority","job_source_alias","job_calendar_historical_holds"]){
   await db.query(`ALTER TABLE platform.${table} ENABLE ROW LEVEL SECURITY;
    CREATE POLICY wf_n2_legacy ON platform.${table} FOR SELECT TO "${legacy}" USING(true);
    CREATE POLICY wf_n2_writer ON platform.${table} FOR SELECT TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=${table}.job_id))`);
  }
  for(const table of ["work_item","visit_item","visit_history","receipt","calendar_intent"]){
   await db.query(`ALTER TABLE workflow_rel.${table} ENABLE ROW LEVEL SECURITY; CREATE POLICY wf_scoped ON workflow_rel.${table} TO "${writer}" USING(workflow_rel.writer_allowed(org_id,business,job_id)) WITH CHECK(workflow_rel.writer_allowed(org_id,business,job_id))`);
  }
  const asRole=(role:string,sql:string,params:unknown[]=[])=>pools.get(role)!.query(sql,params).then(r=>r.rows);
  const legacyQuery:Query=async(sql,params=[])=>asRole(legacy,sql,params) as Promise<never[]>;
  assert.equal(await workflowFenceInstalled(legacyQuery,{}),true);
  for(const job of [id,alias,historical,"f".repeat(32)])assert.equal(await legacyWorkflowHeld(legacyQuery,job),true);
  assert.equal(await legacyWorkflowHeld(legacyQuery,other,"emporo"),false);
  assert.equal(await legacyWorkflowHeld(legacyQuery,other,"emoro"),true);
  await assert.rejects(assertLegacyWorkflowEvent(legacyQuery,"historical-event"),/protected/);
  await assertLegacyWorkflowEvent(legacyQuery,"unrelated-event");
  const autoGuard=await openN2AutomationGuard(legacyQuery,{PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1"});
  assert.ok(autoGuard); assert.equal(await autoGuard(id),true); assert.equal(await autoGuard(other),false);
  let providerCalls=0;
  const fakeFetch=(async()=>{providerCalls++;return Response.json({access_token:"fixture-token",id:"fixture-created"})}) as typeof fetch;
  const calendarEnv={CALENDAR_SYNC_ENABLED:"1",CALENDAR_SYNC_REAL_JOBS:"1",GOOGLE_CALENDAR_CLIENT_ID:"fixture",GOOGLE_CALENDAR_CLIENT_SECRET:"fixture",GOOGLE_CALENDAR_REFRESH_TOKEN:"fixture",PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1"};
  const calendarPayload={calendar:"fixture",action:"delete",event:"historical-event",phone:"0430016655"};
  assert.equal((await applyCalendarPlan(calendarPayload,fakeFetch,calendarEnv,legacyQuery,{jobId:other,business:"emporo"})).action,"failed");
  assert.equal((await applyCalendarPlan({...calendarPayload,event:""},fakeFetch,calendarEnv,legacyQuery,{jobId:id,business:"emoro"})).action,"failed");
  assert.equal((await applyCalendarPlan(calendarPayload,fakeFetch,calendarEnv)).action,"failed");
  assert.equal(providerCalls,0);
  const writerPool=pools.get(writer)!;
  const writerQuery:Query=attachPgPoolTransaction(async(sql,params=[]) => (await writerPool.query(sql,params)).rows as never[],writerPool);
  await assert.rejects(asRole(legacy,"UPDATE platform.jobs SET status='Complete' WHERE notion_id=$1",[id]),/fenced/);
  await assert.rejects(asRole(legacy,"UPDATE platform.jobs SET google_calendar_event_id='wrong-event' WHERE notion_id=$1",[id]),/projection fenced/);
  await assert.rejects(asRole(legacy,"UPDATE platform.jobs SET waiting_event_id='wrong-wait' WHERE notion_id=$1",[id]),/projection fenced/);
  
  await assert.rejects(asRole(legacy,"DELETE FROM platform.job_visits WHERE job_id=$1",[historical]),/fenced/);
  await assert.rejects(asRole(legacy,"INSERT INTO platform.job_visits(id,job_id,position) VALUES('alias-intrusion',$1,1)",[alias]),/fenced/);
  await assert.rejects(asRole(legacy,"INSERT INTO platform.departures(job_id,visit_number,departed_at) VALUES($1,1,now())",[alias]),/fenced/);
  await assert.rejects(asRole(legacy,"TRUNCATE platform.job_visits"),/permission denied/);
  await assert.rejects(asRole(legacy,"ALTER TABLE platform.job_visits DISABLE TRIGGER ALL"),/must be owner/);
  await assert.rejects(asRole(legacy,"UPDATE platform.jobs SET wf_phase='legacy' WHERE notion_id=$1",[id]),/permission denied/);
  await assert.rejects(asRole(legacy,"SET ROLE "+writer),/permission denied/);
  await asRole(legacy,"UPDATE platform.jobs SET title='Ordinary non-operational edit' WHERE notion_id=$1",[id]);
  await asRole(legacy,"UPDATE platform.jobs SET status='Quoting' WHERE notion_id=$1",[other]);
  // Actual 071 A11 identities and deferred consistency remain compatible.
  const bookingSql="INSERT INTO platform.booking_cards(legal_entity_id,business,job_id,token_hash,scheduled_start,scheduled_end) VALUES($1,$1,$2,$3,'2027-01-06 09:00+11','2027-01-06 10:00+11') RETURNING id";
  await assert.rejects(asRole(legacy,bookingSql,["emoro",id,"1".repeat(64)]),/workflow legacy relation fenced/);
  const legacyBooking=await asRole(legacy,bookingSql,["emporo",other,"2".repeat(64)]);
  assert.equal(legacyBooking.length,1);
  await asRole(legacy,"UPDATE platform.booking_cards SET status='completed' WHERE id=$1",[legacyBooking[0].id]);
  await assert.rejects(asRole(legacy,"DELETE FROM platform.booking_cards WHERE id=$1",[legacyBooking[0].id]),/A11 booking identity cannot be deleted/);

  assert.equal((await asRole(writer,"SELECT notion_id FROM platform.jobs WHERE notion_id=$1",[other])).length,0);
  await assert.rejects(asRole(writer,"UPDATE platform.jobs SET status='Complete' WHERE notion_id=$1",[id]),/permission denied/);
  await assert.rejects(asRole(writer,"UPDATE platform.invoices SET status='Draft' WHERE notion_id='fixture-invoice'"),/permission denied/);
  await assert.rejects(asRole(writer,"INSERT INTO workflow_rel.writer_acl VALUES($1,$2,'emporo',$3)",[writer,scope.orgId,other]),/permission denied/);
  await assert.rejects(asRole(writer,"INSERT INTO platform.job_visits(id,job_id,position,wf_org,wf_business,wf_status,wf_revision,wf_access) VALUES('orphan-visit',$1,1,$2,'emoro','needs_booking',0,'unverified')",[id,scope.orgId]),/atomic work linkage and receipt/);
  assert.equal((await db.query("SELECT id FROM platform.job_visits WHERE id='orphan-visit'")).length,0);
  await assert.rejects(asRole(writer,"UPDATE platform.jobs SET wf_case_revision=1 WHERE notion_id=$1",[id]),/atomic receipt/);
  await attestWorkflowPrincipal(writerQuery,writer);
  await assert.rejects(attestWorkflowPrincipal(db.query,writer),/not narrowly privileged/);
  const store=relationalWorkflowProof(writerQuery,writer);
  const actor:WorkflowActor={scope,actorId:"fixture staff",canEditVisit:true};
  const command=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});
  const add=command("add",0,{kind:"add",visitId:"fixture-new-visit",itemIds:["repair"]});
  const pair=await Promise.all([executeVisitCommand(store,actor,add),executeVisitCommand(store,actor,add)]);assert.deepEqual(pair[0],pair[1]);
  await executeVisitCommand(store,actor,command("access",1,{kind:"record_access",visitId:"fixture-new-visit",expectedVisitRevision:0,reason:"Tenant granted access",evidenceRef:"fixture note"}));
  const old=await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[id]);
  const book=command("book",2,{kind:"reschedule",visitId:"fixture-new-visit",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"fixture call",reason:"Confirmed"});
  await assert.rejects(executeVisitCommand({withLockedCase:(s,fn)=>store.withLockedCase(s,async tx=>{await fn(tx);throw Error("forced rollback")})},actor,book),/forced rollback/);
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[id]),old);
  assert.equal((await db.query("SELECT * FROM workflow_rel.calendar_intent")).length,0);
  process.env.JOBS_SESSION_SECRET="isolated-fixture-secret";process.env.JOBS_ALLOWED_EMAILS="fixture@example.test";
  const cookie=JOBS_COOKIE+"="+await signJobsSession("fixture@example.test");
  const post=createWorkflowSchedulePost({storeForActor:a=>relationalWorkflowProof(writerQuery,writer,async(tx,scope)=>{await attestWorkflowPrincipal(tx,writer);await attestWorkflowActor(tx,a,scope)}),resolveActor:(email,business,jobId)=>resolveWorkflowActor(writerQuery,email,business,jobId,scope.orgId)});
  // Exercise the existing schedule HTTP entry outside a Next request context.
  // Only the framework request-liveness boundary and dedicated isolated runtime
  // are injected; real authentication, permissions and relational writes remain.
  t.mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
  t.mock.module(new URL("../src/lib/platform/workflow/runtime.ts",import.meta.url).href,{namedExports:{...workflowRuntime,workflowScheduleRuntime:()=>post}});
  const actualRoute=await import("@/app/jobs/api/schedule/route");
  const payload={mode:"workflow",business:"emoro",jobId:id,notify:false,...book};
  const req=(b:unknown)=>new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{cookie,origin:"https://fixture.example.test","content-type":"application/json"},body:JSON.stringify(b)});
  const response=await actualRoute.POST(req(payload));assert.equal(response.status,200);assert.equal((await response.json()).sends,false);
  assert.equal((await actualRoute.POST(req(payload))).status,200);
  const readInput={email:"fixture@example.test",orgId:scope.orgId,business:"emoro" as const,jobId:id};
  const display=await readWorkflowDisplay(writerQuery,tx=>attestWorkflowPrincipal(tx,writer),readInput);
  assert.equal(display?.kind,"verified");assert.equal(display?.nextLabel,"Attend confirmed visit");
  assert.deepEqual(display?.visits,[{id:"fixture-new-visit",revision:2,date:"2027-01-05",time:"morning",status:"booked"}]);
  assert.ok(display);
  // Existing UI adapters consume one actual relational projection and keep
  // the paid invoice and historical completed status untouched.
  const displayFacts={jobId:id,business:"emoro" as const,address:"Fixture",tenant:"",status:"Complete",invoiceState:"paid" as const,operationalWorkflow:display};
  const links=jobStepLinks({jobId:id,business:"emoro"});
  assert.equal(jobNextView(displayFacts,links).notice,display.nextLabel);
  assert.equal(jobNextView(displayFacts,links).action,null);
  assert.equal(jobsToDo([displayFacts],()=>links)[0]?.label,display.nextLabel);
  assert.equal(deskStepItems(displayFacts,links)[0]?.text,display.nextLabel);
  assert.equal(workbenchNextStepLabel({...displayFacts,tenantName:"",tenantPhone:""}),display.nextLabel);

  assert.equal(await readWorkflowDisplay(writerQuery,tx=>attestWorkflowPrincipal(tx,writer),{...readInput,business:"emporo"}),null);
  assert.equal((await post(req({...payload,business:"emporo"}))).status,403);
  await db.query("UPDATE workflow_rel.actor_acl SET can_edit_visit=false WHERE actor_email=$1",["fixture@example.test"]);
  assert.equal((await post(req(payload))).status,403);
  assert.equal(await readWorkflowDisplay(writerQuery,tx=>attestWorkflowPrincipal(tx,writer),readInput),null);
  await db.query("UPDATE workflow_rel.actor_acl SET can_edit_visit=true WHERE actor_email=$1",["fixture@example.test"]);
  await executeVisitCommand(store,actor,command("move",3,{kind:"reschedule",visitId:"fixture-new-visit",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:false,reason:"New time proposed"}));
  await executeVisitCommand(store,actor,command("cancel",4,{kind:"cancel",visitId:"fixture-new-visit",expectedVisitRevision:3,reason:"Cancelled"}));
  const current=await db.query<{wf_status:string;visit_time:string;wf_revision:number}>("SELECT wf_status,visit_time,wf_revision FROM platform.job_visits WHERE id='fixture-new-visit'");
  assert.deepEqual(current,[{wf_status:"cancelled",visit_time:"14:30",wf_revision:4}]);
  const history=await db.query<{time:string|null;appointment_evidence:string|null}>("SELECT time,appointment_evidence FROM workflow_rel.visit_history WHERE visit_id='fixture-new-visit' ORDER BY revision");
  assert.deepEqual(history.map(h=>h.time),[null,null,"morning","14:30"]);
  assert.equal(history[2]?.appointment_evidence,"fixture call");
  assert.equal((await db.query("SELECT * FROM workflow_rel.receipt")).length,5);
  await assert.rejects(asRole(writer,"UPDATE workflow_rel.visit_history SET reason='rewrite'"),/permission denied/);
  await assert.rejects(asRole(legacy,"DELETE FROM platform.job_visits WHERE job_id=$1",[id]),/fenced/);
  await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=3 WHERE notion_id=$1",[id]);
  await assert.rejects(db.query("UPDATE platform.jobs SET wf_phase='legacy',wf_authority_revision=4 WHERE notion_id=$1",[id]),/invalid authority transition|wf_job_admission/);
  await assert.rejects(executeVisitCommand(store,actor,command("reuse",5,{kind:"add",visitId:"another",itemIds:["repair"]})),/not admitted/);
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[historical]),historicalBefore);
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits WHERE job_id=$1",[other]),unrelatedBefore);
  assert.deepEqual(await Promise.all(["invoices","quotes","documents"].map(table=>db.query(`SELECT * FROM platform.${table} ORDER BY 1`))),financialBefore);
 }finally{
  for(const pool of pools.values())await pool.end().catch(()=>undefined);
  await db.close();
  const cleanup=new pg.Client({connectionString:isolatedPgUrl()});
  try {await cleanup.connect();for(const role of roles)await cleanup.query(`DROP ROLE IF EXISTS "${role}"`)}finally{await cleanup.end()}
 }
});
