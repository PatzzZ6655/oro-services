import {calendarBoundSelection} from "@/lib/platform/integrations/manual-provider-adapters";
import {createManualProviderPost} from "@/lib/platform/integrations/manual-provider-entry";
import {signJobsSession,JOBS_COOKIE} from "@/lib/jobs-app/session";
import {reviewedFixtureSql,fixtureRoleSql} from "./provider-admission-fixture";
import {previewManualCalendar,calendarApprovalValidator} from "@/lib/platform/integrations/manual-calendar-preview";
import {prepareApprovedArchiveLedger,archiveCandidateDigest} from "@/lib/platform/integrations/manual-archive-ledger";
import {sealManualProviderApproval,type ManualProviderApproval} from "@/lib/platform/integrations/manual-provider-approval";
import {attestIsolatedProviderPrincipal} from "@/lib/platform/integrations/provider-admission";
import {archiveLedger} from "@/lib/platform/sweep/archive-ledger";
import {archiveManifestHash,shaArchiveBytes,type ArchiveManifest} from "@/lib/platform/sweep/archive-contract";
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
import {SyntheticCalendar,dispatchSyntheticCalendar,recoverSyntheticCalendar} from "./workflow-calendar-execution-harness";
import {reserveCalendarDispatchInTransaction,readCalendarDispatchReservation} from "@/lib/platform/workflow/calendar-dispatch-reservation";
import type {CalendarAdmission} from "@/lib/platform/workflow/calendar-dispatch-plan";

import {dispatchCalendarPilot,recoverCalendarPilot,dispatchManagedCalendar,recoverManagedCalendar} from "@/lib/platform/workflow/calendar-pilot-http";
import {FakeCalendarHttp} from "./workflow-calendar-http-fixture";

const sha=(sql:string)=>createHash("sha256").update(sql).digest("hex");

test("PG18 atomic calendar claim and manual provider review with scoped real roles",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","019_platform_job_times.sql","071_a11_link_persistence.sql","054_job_step_log.sql","063_schema_migration_ledger.sql"]});
 const suffix=db.schema.slice(3);
 const writer="wf_writer_"+suffix;
 const dispatcher="wf_writer_"+randomBytes(16).toString("hex");
 let dispatcherCreated=false;
 const archiver="a13_fixture_"+randomBytes(8).toString("hex");
 let archiverCreated=false;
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


  // Synthetic provider + actual PG18 ledger: a response lost after mutation
  // must not cause a duplicate appointment, even across workers and hold.
  await db.query("UPDATE platform.jobs SET wf_phase='prepared',wf_authority_revision=4 WHERE notion_id=$1",[jobId]);
  await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=5 WHERE notion_id=$1",[jobId]);
  const cmd=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({...command(intentId,expectedCaseRevision,change),expectedAuthorityRevision:5});
  const visitId="visit-execute";
  await executeVisitCommand(storeA,actor,cmd("add-execute",3,{kind:"add",visitId,itemIds:["work"],additionalReason:"second independent synthetic visit"}));
  await executeVisitCommand(storeA,actor,cmd("access-execute",4,{kind:"record_access",visitId,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  const slot={date:"2027-01-05",time:"morning"};
  await executeVisitCommand(storeA,actor,cmd("book-execute",5,{kind:"reschedule",visitId,expectedVisitRevision:1,...slot,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  const executionIntent:CalendarIntent={...actor.scope,intentId:"book-execute",visitId,visitRevision:2,action:"reconcile_slot",state:"pending"};
  const provider=new SyntheticCalendar();
  const otherVisitId="visit-claim";
  const otherEventId=provider.eventId(actor.scope,otherVisitId);
  provider.seed({...actor.scope,visitId:otherVisitId,eventId:otherEventId,revision:2,slot});
  const distinctId=provider.eventId(actor.scope,visitId);
  assert.notEqual(distinctId,otherEventId);
  provider.failAfterWrite=true;
  const dispatch=await Promise.allSettled([
   dispatchSyntheticCalendar(storeA,provider,actor.scope,executionIntent,2,"execute-a",slot),
   dispatchSyntheticCalendar(storeB,provider,actor.scope,executionIntent,2,"execute-b",slot),
  ]);
  assert.equal(dispatch.filter(x=>x.status==="fulfilled").length,1);
  const winnerExecution=dispatch.find(x=>x.status==="fulfilled");
  assert.equal(winnerExecution?.value.state,"uncertain");
  const claimExecution=winnerExecution?.value.claimRef!;
  assert.ok(claimExecution);
  assert.equal(provider.writes,1);
  assert.equal(provider.read(distinctId)?.revision,2);
  assert.deepEqual(provider.read(otherEventId)?.slot,slot);
  await assert.rejects(dispatchSyntheticCalendar(storeB,provider,actor.scope,executionIntent,2,"never-retry",slot),/cannot be claimed/);
  assert.equal(provider.writes,1);
  await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=6 WHERE notion_id=$1",[jobId]);
  provider.unavailable=true;
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,executionIntent,claimExecution,slot)).state,"uncertain");
  provider.unavailable=false;
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,executionIntent,claimExecution,{...slot,time:"afternoon"})).state,"uncertain");
  await assert.rejects(recoverSyntheticCalendar(storeB,provider,actor.scope,executionIntent,"other-claim",slot),/cannot be recorded/);
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,executionIntent,claimExecution,slot)).state,"confirmed");
  assert.equal(provider.writes,1);
  await db.query("UPDATE platform.jobs SET wf_phase='prepared',wf_authority_revision=7 WHERE notion_id=$1",[jobId]);
  await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=8 WHERE notion_id=$1",[jobId]);
  const cmd8=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({...command(intentId,expectedCaseRevision,change),expectedAuthorityRevision:8});
  const moved={date:"2027-01-06",time:"14:30"};
  await executeVisitCommand(storeA,actor,cmd8("move-execute",6,{kind:"reschedule",visitId,expectedVisitRevision:2,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"moved"}));
  const moveIntent:CalendarIntent={...executionIntent,intentId:"move-execute",visitRevision:3};
  assert.equal((await dispatchSyntheticCalendar(storeA,provider,actor.scope,moveIntent,3,"move-claim",moved)).state,"confirmed");
  assert.equal(provider.writes,2);
  assert.deepEqual(provider.read(distinctId)?.slot,moved);
  assert.deepEqual(provider.read(otherEventId)?.slot,slot);
  await executeVisitCommand(storeA,actor,cmd8("cancel-execute",7,{kind:"cancel",visitId,expectedVisitRevision:3,reason:"cancelled"}));
  const cancelIntent:CalendarIntent={...executionIntent,intentId:"cancel-execute",visitRevision:4,action:"remove_slot"};
  provider.failAfterWrite=true;
  assert.equal((await dispatchSyntheticCalendar(storeA,provider,actor.scope,cancelIntent,4,"cancel-claim")).state,"uncertain");
  assert.equal(provider.writes,3);
  provider.unavailable=true;
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,cancelIntent,"cancel-claim")).state,"uncertain");
  provider.unavailable=false;
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,cancelIntent,"cancel-claim")).state,"confirmed");
  assert.equal(provider.read(distinctId),null);
  assert.deepEqual(provider.read(otherEventId)?.slot,slot);
  assert.equal(provider.writes,3);

  // Wrong ownership at the exact candidate ID never permits a mutation or
  // acknowledgement; a hold before a new claim also prevents dispatch.
  const collisionVisit="visit-collision";
  await executeVisitCommand(storeA,actor,cmd8("add-collision",8,{kind:"add",visitId:collisionVisit,itemIds:["work"],additionalReason:"independent visit"}));
  await executeVisitCommand(storeA,actor,cmd8("access-collision",9,{kind:"record_access",visitId:collisionVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd8("book-collision",10,{kind:"reschedule",visitId:collisionVisit,expectedVisitRevision:1,...slot,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  const collisionIntent:CalendarIntent={...executionIntent,intentId:"book-collision",visitId:collisionVisit};
  const collisionId=provider.eventId(actor.scope,collisionVisit);
  provider.seed({...actor.scope,legalEntityId:"emporo",visitId:collisionVisit,eventId:collisionId,revision:1,slot});
  await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=9 WHERE notion_id=$1",[jobId]);
  await assert.rejects(dispatchSyntheticCalendar(storeA,provider,actor.scope,collisionIntent,2,"hold-denied",slot),/cannot be claimed/);
  assert.equal(provider.writes,3);
  await db.query("UPDATE platform.jobs SET wf_phase='prepared',wf_authority_revision=10 WHERE notion_id=$1",[jobId]);
  await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=11 WHERE notion_id=$1",[jobId]);
  assert.equal((await dispatchSyntheticCalendar(storeA,provider,actor.scope,collisionIntent,2,"collision-claim",slot)).state,"uncertain");
  assert.equal((await recoverSyntheticCalendar(storeB,provider,actor.scope,collisionIntent,"collision-claim",slot)).state,"uncertain");
  assert.equal(provider.read(collisionId)?.legalEntityId,"emporo");
  assert.equal(provider.writes,3);

  // Durable descriptor admission under the same physical transaction and lock.
  const dispatchSql=readFileSync(new URL("../db/drafts/083-workflow-calendar-dispatch.sql",import.meta.url),"utf8");
  await assert.rejects(db.query(dispatchSql),/approved isolated database/);
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.workflow_calendar_dispatch_approved='1'");
   await q(dispatchSql);
  });
  await db.query(`GRANT UPDATE(dispatch_plan,dispatch_sha256) ON workflow_rel.calendar_intent TO "${writer}"; GRANT SELECT(google_calendar_event_id) ON platform.jobs TO "${writer}"; GRANT SELECT(event_id) ON platform.job_visits TO "${writer}"`);
  // The six permitted evidence columns are sufficient. A dispatcher must not
  // receive table-wide UPDATE, identity mutation, delete or truncate.
  const grants=(await poolA.query("SELECT has_table_privilege(current_user,'workflow_rel.calendar_intent','UPDATE') AS table_update, has_column_privilege(current_user,'workflow_rel.calendar_intent','state','UPDATE') AS state_update, has_column_privilege(current_user,'workflow_rel.calendar_intent','dispatch_plan','UPDATE') AS plan_update, has_column_privilege(current_user,'workflow_rel.calendar_intent','job_id','UPDATE') AS job_update")).rows[0];
  assert.deepEqual(grants,{table_update:false,state_update:true,plan_update:true,job_update:false});
  await assert.rejects(poolA.query("UPDATE workflow_rel.calendar_intent SET job_id=job_id WHERE false"),/permission denied/);
  await assert.rejects(poolA.query("DELETE FROM workflow_rel.calendar_intent WHERE false"),/permission denied/);
  await assert.rejects(poolA.query("TRUNCATE workflow_rel.calendar_intent"),/permission denied/);

  // Install exact 085 review body except fixture-specific role names.
  await runQueryTransaction(db.query,async q=>{
   await q("SET LOCAL oro.a13_isolated_approved='1'");
   await q(readFileSync(new URL("../db/migrations/075_a13_archive_contract.sql",import.meta.url),"utf8"));
   await q(readFileSync(new URL("../db/drafts/081_a13_archive_filename_gate.sql",import.meta.url),"utf8"));
   await q("ALTER TABLE platform.archive_intents ENABLE ROW LEVEL SECURITY; ALTER TABLE platform.archive_events ENABLE ROW LEVEL SECURITY; REVOKE ALL ON platform.archive_intents,platform.archive_events FROM PUBLIC");
  });
  const dp=randomBytes(24).toString("hex"),ap=randomBytes(24).toString("hex");
  const roleBody=fixtureRoleSql((await reviewedFixtureSql(db.query,"085")).body,dispatcher,archiver);
  await runQueryTransaction(db.query,async q=>{await q(roleBody);}); dispatcherCreated=true; archiverCreated=true;
  const locked=await db.query<Record<string,boolean>>(`SELECT rolcanlogin,rolinherit,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname IN ('${dispatcher}','${archiver}') ORDER BY rolname`);
  assert.equal(locked.length,2);assert.ok(locked.every(r=>Object.values(r).every(v=>v===false)));
  assert.deepEqual(await db.query('SELECT count(*)::int n FROM platform.archive_scope_acl'),[{n:0}]);
  // Actual isolated login only, with fresh randomly generated fixture passwords.
  await db.query(`ALTER ROLE "${dispatcher}" LOGIN PASSWORD '${dp}'; ALTER ROLE "${archiver}" LOGIN PASSWORD '${ap}'`);
  await db.query(`INSERT INTO workflow_rel.writer_acl VALUES($1,'oro','emoro',$2)`,[dispatcher,jobId]);
  const apUrl=new URL(db.url);apUrl.username=archiver;apUrl.password=ap;
  const apPool=new pg.Pool({connectionString:apUrl.href,max:1});apPool.on('error',()=>undefined);pools.push(apPool);
  const aq:Query=async (sql,params=[]) => (await apPool.query(sql,params)).rows as never[];
  await attestIsolatedProviderPrincipal(aq,"archive",archiver);
  await db.query('CREATE POLICY fixture_public_wide ON platform.archive_intents FOR SELECT TO PUBLIC USING(true)');
  await assert.rejects(attestIsolatedProviderPrincipal(aq,"archive",archiver),/admission denied/);
  await db.query('DROP POLICY fixture_public_wide ON platform.archive_intents');
  await db.query(`GRANT SELECT(notion_id) ON platform.jobs TO "${archiver}"`);
  await assert.rejects(attestIsolatedProviderPrincipal(aq,"archive",archiver),/admission denied/);
  await db.query(`REVOKE SELECT(notion_id) ON platform.jobs FROM "${archiver}"`);
  await db.query('ALTER TABLE platform.archive_events DISABLE ROW LEVEL SECURITY');
  await assert.rejects(attestIsolatedProviderPrincipal(aq,"archive",archiver),/admission denied/);
  await db.query('ALTER TABLE platform.archive_events ENABLE ROW LEVEL SECURITY');
  await attestIsolatedProviderPrincipal(aq,"archive",archiver);
  const ledger=archiveLedger(aq);
  const mb=new TextEncoder().encode('synthetic085');const m:ArchiveManifest={orgId:'fixture-org',legalEntityId:'emoro',scopeId:'fixture-scope',sourceAccountId:'source-account',sourceObjectId:'source-key',sourceRevision:'rev1',sha256:shaArchiveBytes(mb),sizeBytes:mb.length,targetAccountId:'target-account',targetRootId:'root-id',targetFolderId:'folder-id',targetObjectId:'copy-key',mimeType:'text/plain',sharingSha256:'a'.repeat(64),sourceFilename:'source.txt',filename:'copy.txt',sensitive:false};
  const approval=(n:ArchiveManifest,ref='approve')=>({ref,approvedBy:'fixture-operator',manifestHash:archiveManifestHash(n),sensitiveConfirmed:false});
  await assert.rejects(ledger.reserve(m,approval(m)),/row-level security/);
  await db.query("INSERT INTO platform.archive_scope_acl VALUES($1,'fixture-org','emoro','fixture-scope')",[archiver]);
  assert.equal(await ledger.reserve(m,approval(m)),true);
  const foreign={...m,legalEntityId:'emporo',sourceObjectId:'other-source',targetObjectId:'other-copy'};
  await assert.rejects(ledger.reserve(foreign,approval(foreign,'cross-company')),/row-level security/);
  const otherScope={...m,scopeId:'other-scope',sourceObjectId:'other-scope-source',targetObjectId:'other-scope-copy'};
  await assert.rejects(ledger.reserve(otherScope,approval(otherScope,'cross-scope')),/row-level security/);
  const manifest=archiveManifestHash(m);
  await ledger.append(manifest,{state:'copied',objectId:m.targetObjectId,verifiedSha:null});
  await ledger.append(manifest,{state:'verified',objectId:m.targetObjectId,verifiedSha:m.sha256});
  await ledger.append(manifest,{state:'registered',objectId:m.targetObjectId,verifiedSha:m.sha256});
  assert.deepEqual(await aq('SELECT state FROM platform.archive_events ORDER BY seq'),[{state:'copied'},{state:'verified'},{state:'registered'}]);
  await assert.rejects(aq('UPDATE platform.archive_intents SET reserved_at=clock_timestamp()'),/immutable|row-level security/);
  await assert.rejects(aq("INSERT INTO platform.archive_scope_acl VALUES(current_user,'fixture-org','emporo','fixture-scope')"),/permission denied/);
  await assert.rejects(aq('SELECT notion_id FROM platform.jobs'),/permission denied/);
  assert.equal(await ledger.reserve(m,approval(m)),false);
  const manualManifest:ArchiveManifest={...m,sourceObjectId:'manual-source',targetObjectId:'manual-copy',sha256:shaArchiveBytes(new TextEncoder().encode('manual-fixture')),sizeBytes:14};
  const secret='fixture-only-manual-provider-secret-long';let clock=1800000000000;
  const expectation:ManualProviderApproval={lane:'archive',action:'execute',actor:'fixture.staff@example.test',orgId:m.orgId,legalEntityId:m.legalEntityId,scopeId:m.scopeId,candidateSha256:archiveCandidateDigest(manualManifest,false)};
  const approved=sealManualProviderApproval(expectation,secret,clock);
  const input={query:queryFor(apPool),manifest:manualManifest,actor:expectation.actor,sensitiveConfirmed:false,token:approved,secret,attest:(tx:Query)=>attestIsolatedProviderPrincipal(tx,'archive',archiver),now:()=>clock};
  await assert.rejects(prepareApprovedArchiveLedger({...input,manifest:{...manualManifest,targetObjectId:'other-copy'}}),/denied/);
  const prepared=await prepareApprovedArchiveLedger(input);
  await assert.rejects(prepared.ledger.append(archiveManifestHash(manualManifest),{state:'unknown',objectId:null,verifiedSha:null}),/denied/);
  assert.equal(await prepared.ledger.reserve(manualManifest,prepared.approval),true);
  assert.equal(await prepared.ledger.reserve(manualManifest,prepared.approval),false);
  clock+=300001; // evidence remains appendable after the single approved attempt has been claimed
  await prepared.ledger.append(archiveManifestHash(manualManifest),{state:'copied',objectId:manualManifest.targetObjectId,verifiedSha:null});
  await prepared.ledger.append(archiveManifestHash(manualManifest),{state:'verified',objectId:manualManifest.targetObjectId,verifiedSha:manualManifest.sha256});
  await prepared.ledger.append(archiveManifestHash(manualManifest),{state:'registered',objectId:manualManifest.targetObjectId,verifiedSha:manualManifest.sha256});
  await assert.rejects(prepareApprovedArchiveLedger(input),/denied/);

  const dispUrl=new URL(db.url);dispUrl.username=dispatcher;dispUrl.password=dp;
  const makeDisp=()=>{const pool=new pg.Pool({connectionString:dispUrl.href,max:2});pool.on("error",()=>undefined);pools.push(pool);return pool;};
  const dispPoolA=makeDisp(),dispPoolB=makeDisp();
  await attestIsolatedProviderPrincipal(queryFor(dispPoolA),"calendar",dispatcher);
  await db.query('ALTER POLICY wf_dispatch_jobs_lock ON platform.jobs WITH CHECK(true)');
  await assert.rejects(attestIsolatedProviderPrincipal(queryFor(dispPoolA),"calendar",dispatcher),/admission denied/);
  await db.query('ALTER POLICY wf_dispatch_jobs_lock ON platform.jobs WITH CHECK(false)');
  await db.query(`GRANT UPDATE(visit_date) ON platform.job_visits TO "${dispatcher}"`);
  await assert.rejects(attestIsolatedProviderPrincipal(queryFor(dispPoolA),"calendar",dispatcher),/admission denied/);
  await db.query(`REVOKE UPDATE(visit_date) ON platform.job_visits FROM "${dispatcher}"`);
  await db.query('ALTER TABLE workflow_rel.calendar_intent DISABLE TRIGGER wf_calendar_dispatch_immutable');
  await assert.rejects(attestIsolatedProviderPrincipal(queryFor(dispPoolA),"calendar",dispatcher),/admission denied/);
  await db.query('ALTER TABLE workflow_rel.calendar_intent ENABLE TRIGGER wf_calendar_dispatch_immutable');
  await attestIsolatedProviderPrincipal(queryFor(dispPoolA),"calendar",dispatcher);
  const dispA=relationalWorkflowProof(queryFor(dispPoolA),dispatcher),dispB=relationalWorkflowProof(queryFor(dispPoolB),dispatcher);
  const g=(await dispPoolA.query(`SELECT has_table_privilege(current_user,'platform.jobs','UPDATE') AS job_table_update,has_table_privilege(current_user,'platform.job_visits','UPDATE') AS visit_update,has_table_privilege(current_user,'workflow_rel.calendar_intent','INSERT') AS intent_insert,has_table_privilege(current_user,'workflow_rel.calendar_intent','UPDATE') AS table_update,has_column_privilege(current_user,'workflow_rel.calendar_intent','dispatch_plan','UPDATE') AS plan_update,has_any_column_privilege(current_user,'platform.invoices','SELECT') AS invoice_read,pg_has_role(current_user,'${writer}','MEMBER') AS writer_member`)).rows[0];
  assert.deepEqual(g,{job_table_update:false,visit_update:false,intent_insert:false,table_update:false,plan_update:true,invoice_read:false,writer_member:false});
  await assert.rejects(dispPoolA.query("UPDATE platform.jobs SET wf_case_revision=wf_case_revision+1 WHERE notion_id=$1",[jobId]),/row-level security/);
  await assert.rejects(dispPoolA.query("UPDATE platform.job_visits SET visit_date='2027-07-01' WHERE job_id=$1",[jobId]),/permission denied/);
  await assert.rejects(dispPoolA.query("INSERT INTO workflow_rel.writer_acl VALUES(current_user,'oro','emporo',$1)",[jobId]),/permission denied/);
  const foreignScope={...actor.scope,legalEntityId:"emporo" as const};
  await assert.rejects(dispA.withLockedCase(foreignScope,async()=>undefined),/scope or least-privileged/);
  const cmd11=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({...command(intentId,expectedCaseRevision,change),expectedAuthorityRevision:11});
  const durableVisit="visit-durable";
  await executeVisitCommand(storeA,actor,cmd11("add-durable",11,{kind:"add",visitId:durableVisit,itemIds:["work"],additionalReason:"durable plan fixture"}));
  await executeVisitCommand(storeA,actor,cmd11("access-durable",12,{kind:"record_access",visitId:durableVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-durable",13,{kind:"reschedule",visitId:durableVisit,expectedVisitRevision:1,...slot,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  const durableIntent:CalendarIntent={...executionIntent,intentId:"book-durable",visitId:durableVisit};
  const admission:CalendarAdmission={...actor.scope,visitId:durableVisit,calendarId:"isolated-calendar@group.calendar.google.com",ownership:"new_managed"};
  const reserve=(store:typeof storeA,intentId:string,revision:number,claimRef:string,a=admission)=>reserveCalendarDispatchInTransaction(store,actor.scope,durableVisit,intentId,11,revision,claimRef,async()=>a);
  const preview=await previewManualCalendar(dispA,actor.scope,durableVisit,'book-durable',11,2,async()=>admission);
  assert.equal((await db.query<{state:string}>("SELECT state FROM workflow_rel.calendar_intent WHERE intent_id='book-durable'"))[0]?.state,'pending');
  const expectedManual:ManualProviderApproval={lane:'calendar',action:'execute',actor:actor.actorId,orgId:actor.scope.orgId,legalEntityId:actor.scope.legalEntityId,scopeId:actor.scope.jobId,candidateSha256:preview.candidateSha256};
  const approvalTime=1800000000000,approvalToken=sealManualProviderApproval(expectedManual,secret,approvalTime);
  const guard=calendarApprovalValidator({actor:actor.actorId,scope:actor.scope,authorityRevision:11,approvedCandidateSha256:preview.candidateSha256,token:approvalToken,secret,now:()=>approvalTime+1});
  const wrongGuard=calendarApprovalValidator({actor:actor.actorId,scope:actor.scope,authorityRevision:11,approvedCandidateSha256:'f'.repeat(64),token:approvalToken,secret,now:()=>approvalTime+1});
  await assert.rejects(reserveCalendarDispatchInTransaction(dispA,actor.scope,durableVisit,'book-durable',11,2,'bad-approval',async()=>admission,wrongGuard),/denied/);
  assert.equal((await db.query<{state:string}>("SELECT state FROM workflow_rel.calendar_intent WHERE intent_id='book-durable'"))[0]?.state,'pending');

  await assert.rejects(claimCalendarIntentInTransaction(dispA,actor.scope,durableIntent,2,"old-claim"),/requires immutable dispatch plan/);
  await assert.rejects(reserve(dispA,"book-durable",2,"historical",{...admission,ownership:"historical_review"}),/requires exact/);
  const racePlan=await Promise.allSettled([reserveCalendarDispatchInTransaction(dispA,actor.scope,durableVisit,"book-durable",11,2,"plan-a",async()=>admission,guard),reserveCalendarDispatchInTransaction(dispB,actor.scope,durableVisit,"book-durable",11,2,"plan-b",async()=>admission,guard)]);
  assert.equal(racePlan.filter(x=>x.status==="fulfilled").length,1);
  const reserved=racePlan.find(x=>x.status==="fulfilled")?.value!;
  assert.ok(reserved);assert.equal(reserved.plan.operation,"insert");assert.match(reserved.plan.eventId!,/^[a-f0-9]{64}$/);
  assert.deepEqual(await readCalendarDispatchReservation(dispB,actor.scope,durableVisit,"book-durable",reserved.claimRef),reserved);
  await assert.rejects(readCalendarDispatchReservation(dispB,actor.scope,durableVisit,"book-durable","wrong-ref"),/denied/);
  await assert.rejects(db.query("UPDATE workflow_rel.calendar_intent SET dispatch_sha256=$2 WHERE intent_id=$1",["book-durable","f".repeat(64)]),/immutable/);
  const confirm=async(intentId:string,revision:number,claimRef:string,eventId?:string)=>recordCalendarEvidenceInTransaction(dispB,actor.scope,claimRef,{intentId,visitId:durableVisit,visitRevision:revision,state:"confirmed",evidenceRef:"fixture-"+intentId,providerEventId:eventId});
  await assert.rejects(confirm("book-durable",2,reserved.claimRef,"wrong"),/wf_calendar_dispatch_shape/);
  assert.equal((await confirm("book-durable",2,reserved.claimRef,reserved.plan.eventId!)).state,"confirmed");
  await executeVisitCommand(storeA,actor,cmd11("move-durable",14,{kind:"reschedule",visitId:durableVisit,expectedVisitRevision:2,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"moved"}));
  const movedPlan=await reserve(dispA,"move-durable",3,"move-durable-claim");
  assert.equal(movedPlan.plan.operation,"update");
  assert.equal(movedPlan.plan.eventId,reserved.plan.eventId);
  await confirm("move-durable",3,movedPlan.claimRef,movedPlan.plan.eventId!);
  await executeVisitCommand(storeA,actor,cmd11("withdraw-durable",15,{kind:"reschedule",visitId:durableVisit,expectedVisitRevision:3,...moved,agreed:false,reason:"needs new appointment"}));
  const removePlan=await reserve(dispA,"withdraw-durable",4,"withdraw-durable-claim");
  assert.equal(removePlan.plan.operation,"delete");
  assert.equal(removePlan.plan.eventId,reserved.plan.eventId);
  await confirm("withdraw-durable",4,removePlan.claimRef);
  await executeVisitCommand(storeA,actor,cmd11("rebook-durable",16,{kind:"reschedule",visitId:durableVisit,expectedVisitRevision:4,date:"2027-01-07",time:"afternoon",agreed:true,appointmentEvidenceRef:"synthetic-rebook",reason:"rebooked"}));
  const rebookPlan=await reserve(dispA,"rebook-durable",5,"rebook-durable-claim");
  assert.equal(rebookPlan.plan.operation,"insert");assert.notEqual(rebookPlan.plan.eventId,reserved.plan.eventId);
  await confirm("rebook-durable",5,rebookPlan.claimRef,rebookPlan.plan.eventId!);
  await assert.rejects(readCalendarDispatchReservation(dispB,actor.scope,durableVisit,"book-durable",reserved.claimRef),/denied/);
  const dbPlans=await db.query<{state:string;dispatch_plan:unknown;dispatch_sha256:string}>("SELECT state,dispatch_plan,dispatch_sha256 FROM workflow_rel.calendar_intent WHERE visit_id=$1 ORDER BY visit_revision",[durableVisit]);
  assert.equal(dbPlans.length,4);assert.ok(dbPlans.every(r=>r.state==="confirmed"&&r.dispatch_plan&&r.dispatch_sha256));
  await assert.rejects(db.query("DELETE FROM workflow_rel.calendar_intent WHERE intent_id='rebook-durable'"),/immutable/);
  await assert.rejects(db.query("TRUNCATE workflow_rel.calendar_intent"),/immutable/);
  await assert.rejects(db.query("INSERT INTO workflow_rel.calendar_intent(org_id,business,job_id,intent_id,visit_id,visit_revision,action,state,claimed_by) SELECT org_id,business,job_id,intent_id,visit_id,visit_revision,action,'claimed','fake' FROM workflow_rel.calendar_intent WHERE intent_id='rebook-durable'"),/requires pending state/);

  // Real database claim plus simulated HTTP transport. Never opens a Google socket.
  const httpVisit="visit-http",http=new FakeCalendarHttp();
  await executeVisitCommand(storeA,actor,cmd11("add-http",17,{kind:"add",visitId:httpVisit,itemIds:["work"],additionalReason:"HTTP pilot"}));
  await executeVisitCommand(storeA,actor,cmd11("access-http",18,{kind:"record_access",visitId:httpVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-http",19,{kind:"reschedule",visitId:httpVisit,expectedVisitRevision:1,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  const httpRequest=(store:typeof storeA,intentId:string,visitRevision:number,claimRef:string)=>({store,scope:actor.scope,visitId:httpVisit,intentId,claimRef,visitRevision,authorityRevision:11,resolveAdmission:async()=>({...admission,visitId:httpVisit})});
  http.shared=true;
  await assert.rejects(dispatchCalendarPilot(httpRequest(dispA,"book-http",2,"shared"),http.transport),/refused/);
  assert.equal(http.writes.length,0);
  http.shared=false;http.failAfterWrite=true;
  const httpRace=await Promise.allSettled([dispatchCalendarPilot(httpRequest(dispA,"book-http",2,"http-a"),http.transport),dispatchCalendarPilot(httpRequest(dispB,"book-http",2,"http-b"),http.transport)]);
  assert.equal(httpRace.filter(x=>x.status==="fulfilled").length,1);
  const first=httpRace.find(x=>x.status==="fulfilled")?.value!;
  assert.equal(first.state,"uncertain");assert.deepEqual(http.writes,["POST"]);
  const httpId=[...http.events.keys()][0]!;
  http.failReadback=false;
  assert.equal((await recoverCalendarPilot(httpRequest(dispB,"book-http",2,first.claimRef!),http.transport)).state,"confirmed");
  assert.deepEqual(http.writes,["POST"]);
  await assert.rejects(dispatchCalendarPilot(httpRequest(dispA,"book-http",2,"never-repeat"),http.transport));
  await executeVisitCommand(storeA,actor,cmd11("move-http",20,{kind:"reschedule",visitId:httpVisit,expectedVisitRevision:2,date:"2027-01-08",time:"09:30",agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"moved"}));
  assert.equal((await dispatchCalendarPilot(httpRequest(dispA,"move-http",3,"move-http-claim"),http.transport)).state,"confirmed");
  assert.deepEqual(http.writes,["POST","PUT"]);assert.deepEqual([...http.events.keys()],[httpId]);
  await executeVisitCommand(storeA,actor,cmd11("remove-http",21,{kind:"cancel",visitId:httpVisit,expectedVisitRevision:3,reason:"cancelled"}));
  assert.equal((await dispatchCalendarPilot(httpRequest(dispA,"remove-http",4,"remove-http-claim"),http.transport)).state,"confirmed");
  assert.deepEqual(http.writes,["POST","PUT","DELETE"]);assert.equal(http.events.get(httpId)?.status,"cancelled");
  // A separately created visit with an ambiguous clock window remains pending.
  const windowId="visit-http-window";
  await executeVisitCommand(storeA,actor,cmd11("add-window",22,{kind:"add",visitId:windowId,itemIds:["work"],additionalReason:"window"}));
  await executeVisitCommand(storeA,actor,cmd11("access-window",23,{kind:"record_access",visitId:windowId,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-window",24,{kind:"reschedule",visitId:windowId,expectedVisitRevision:1,...slot,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  await assert.rejects(dispatchCalendarPilot({...httpRequest(dispA,"book-window",2,"window-claim"),visitId:windowId,resolveAdmission:async()=>({...admission,visitId:windowId})},http.transport),/refused/);
  assert.equal((await db.query<{state:string}>("SELECT state FROM workflow_rel.calendar_intent WHERE intent_id='book-window'"))[0]?.state,"pending");
  assert.deepEqual(http.writes,["POST","PUT","DELETE"]);
  // Supersede the unclaimed appointment window with a real clock booking.
  await executeVisitCommand(storeA,actor,cmd11("clock-window",25,{kind:"reschedule",visitId:windowId,expectedVisitRevision:2,date:"2027-07-05",time:"09:00",agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"agreed clock"}));
  const w=(intentId:string,revision:number,claimRef:string)=>({...httpRequest(dispA,intentId,revision,claimRef),visitId:windowId,resolveAdmission:async()=>({...admission,visitId:windowId})});
  assert.equal((await dispatchCalendarPilot(w("clock-window",3,"window-booked"),http.transport)).state,"confirmed");
  const freshId=[...http.events.keys()].find(id=>id!==httpId)!;
  assert.notEqual(freshId,httpId);
  const previousHttp=structuredClone(http.events.get(freshId)!);
  // A changed ETag cannot trigger a retry or mark a new schedule confirmed.
  await executeVisitCommand(storeA,actor,cmd11("move-window",26,{kind:"reschedule",visitId:windowId,expectedVisitRevision:3,date:"2027-07-06",time:"10:00",agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"moved"}));
  http.failEtag=true;
  assert.equal((await dispatchCalendarPilot(w("move-window",4,"window-move"),http.transport)).state,"uncertain");
  assert.deepEqual(http.events.get(freshId),previousHttp);
  assert.deepEqual(http.writes,["POST","PUT","DELETE","POST"]);
  http.failEtag=false;
  await assert.rejects(dispatchCalendarPilot(w("move-window",4,"window-move-again"),http.transport));
  assert.equal((await recoverCalendarPilot(w("move-window",4,"window-move"),http.transport)).state,"uncertain");
  assert.deepEqual(http.writes,["POST","PUT","DELETE","POST"]);
  // Separate managed profile, a new native visit, exact address and signed review.
  const managed=new FakeCalendarHttp();managed.managed=true;
  const managedVisit="visit-managed";
  await executeVisitCommand(storeA,actor,cmd11("add-managed",27,{kind:"add",visitId:managedVisit,itemIds:["work"],additionalReason:"managed profile fixture"}));
  await executeVisitCommand(storeA,actor,cmd11("access-managed",28,{kind:"record_access",visitId:managedVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-managed",29,{kind:"reschedule",visitId:managedVisit,expectedVisitRevision:1,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  let address="123 Fixture Road";const ma=()=>({...admission,visitId:managedVisit,presentation:{address}});
  const manualPreview=await previewManualCalendar(dispA,actor.scope,managedVisit,"book-managed",11,2,async()=>ma());
  const me:ManualProviderApproval={lane:'calendar',action:'execute',actor:actor.actorId,orgId:actor.scope.orgId,legalEntityId:actor.scope.legalEntityId,scopeId:actor.scope.jobId,candidateSha256:manualPreview.candidateSha256};
  const signed=sealManualProviderApproval(me,secret,approvalTime);
  const mr={store:dispA,scope:actor.scope,visitId:managedVisit,intentId:"book-managed",claimRef:"managed-book",visitRevision:2,authorityRevision:11,resolveAdmission:async()=>ma(),previewPlan:manualPreview.plan,actor:actor.actorId,approvedCandidateSha256:manualPreview.candidateSha256,token:signed,approvalSecret:secret,now:()=>approvalTime+100};
  await assert.rejects(dispatchCalendarPilot(mr,managed.transport),/refused/); // synthetic adapter cannot admit managed metadata
  address="Different Fixture Road";await assert.rejects(dispatchManagedCalendar(mr,managed.managedTransport),/denied/);
  address="123 Fixture Road";assert.equal(managed.writes.length,0);
  assert.equal((await dispatchManagedCalendar(mr,managed.managedTransport)).state,"confirmed");
  assert.deepEqual(managed.writes,["POST"]);assert.equal([...managed.events.values()][0]?.location,address);
  await assert.rejects(dispatchManagedCalendar(mr,managed.managedTransport),/requires exact|denied/);
  assert.deepEqual(managed.writes,["POST"]);
  // Same authenticated review endpoint and actual dedicated dispatcher store.
  const entryVisit="visit-entry",entryHttp=new FakeCalendarHttp();entryHttp.managed=true;
  await executeVisitCommand(storeA,actor,cmd11("add-entry",30,{kind:"add",visitId:entryVisit,itemIds:["work"],additionalReason:"operator fixture"}));
  await executeVisitCommand(storeA,actor,cmd11("access-entry",31,{kind:"record_access",visitId:entryVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-entry",32,{kind:"reschedule",visitId:entryVisit,expectedVisitRevision:1,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  process.env.JOBS_SESSION_SECRET="fixture-only-entry-secret";process.env.JOBS_ALLOWED_EMAILS=actor.actorId;process.env.INTERNAL_ALLOWED_EMAILS=actor.actorId;
  const cookie=JOBS_COOKIE+"="+await signJobsSession(actor.actorId);
  let transportLoads=0;
  const entry=createManualProviderPost({enabled:()=>true,secret:()=>secret,now:()=>approvalTime,
   resolve:async(email,s)=>email===actor.actorId&&s.business==="emoro"&&s.lane==="calendar"&&s.selectionId==="entry-fixture"?calendarBoundSelection({actor:email,scope:actor.scope,store:dispA,visitId:entryVisit,intentId:"book-entry",authorityRevision:11,visitRevision:2,resolveAdmission:async()=>({...admission,visitId:entryVisit,presentation:{address}}),approvalSecret:secret,now:()=>approvalTime,getTransport:async()=>{transportLoads++;return entryHttp.managedTransport;}}):null});
  const eb={action:"preview",lane:"calendar",business:"emoro",selectionId:"entry-fixture"};
  const eq=(body:unknown)=>new Request("https://fixture.example.test/jobs/api/provider-review",{method:"POST",headers:{origin:"https://fixture.example.test",cookie,"content-type":"application/json"},body:JSON.stringify(body)});
  const previewResponse=await entry(eq(eb));assert.equal(previewResponse.status,200);
  const review=await previewResponse.json();assert.equal(transportLoads,0);
  const entryConfirm={...eb,action:"confirm",review:review.review,token:review.token};
  address="Changed Fixture Road";assert.equal((await entry(eq(entryConfirm))).status,409);assert.equal(transportLoads,0);
  address="123 Fixture Road";
  const results=await Promise.all(Array.from({length:32},()=>entry(eq(entryConfirm))));
  assert.equal(results.filter(x=>x.status===200).length,1);assert.equal(results.filter(x=>x.status===409).length,31);assert.deepEqual(entryHttp.writes,["POST"]);
  assert.equal([...entryHttp.events.values()][0]?.location,address);
  assert.equal((await entry(eq(entryConfirm))).status,409);assert.deepEqual(entryHttp.writes,["POST"]);
  const lostVisit="visit-entry-lost",lostHttp=new FakeCalendarHttp();lostHttp.managed=true;lostHttp.failAfterWrite=true;
  await executeVisitCommand(storeA,actor,cmd11("add-entry-lost",33,{kind:"add",visitId:lostVisit,itemIds:["work"],additionalReason:"operator recovery fixture"}));
  await executeVisitCommand(storeA,actor,cmd11("access-entry-lost",34,{kind:"record_access",visitId:lostVisit,expectedVisitRevision:0,reason:"verified",evidenceRef:"synthetic-call"}));
  await executeVisitCommand(storeA,actor,cmd11("book-entry-lost",35,{kind:"reschedule",visitId:lostVisit,expectedVisitRevision:1,...moved,agreed:true,appointmentEvidenceRef:"synthetic-agreed",reason:"booked"}));
  const lost=createManualProviderPost({enabled:()=>true,secret:()=>secret,now:()=>approvalTime,
   resolve:async(email,s)=>{
    if(email!==actor.actorId||s.business!=="emoro"||s.selectionId!=="entry-fixture")return null;
    const record=(await db.query<{state:string;claimed_by:string|null}>("SELECT state,claimed_by FROM workflow_rel.calendar_intent WHERE intent_id='book-entry-lost'"))[0];
    if(!record||!["pending","claimed","uncertain"].includes(record.state))return null;
    return calendarBoundSelection({actor:email,scope:actor.scope,store:dispA,visitId:lostVisit,intentId:"book-entry-lost",authorityRevision:11,visitRevision:2,resolveAdmission:async()=>({...admission,visitId:lostVisit,presentation:{address}}),approvalSecret:secret,now:()=>approvalTime,recoveryClaimRef:record.claimed_by??undefined,getTransport:async()=>lostHttp.managedTransport});
   }});
  const firstLost=await (await lost(eq(eb))).json();
  const oldReview={...eb,action:"confirm",review:firstLost.review,token:firstLost.token};
  const lostResult=await (await lost(eq(oldReview))).json();assert.equal(lostResult.state,"uncertain");assert.deepEqual(lostHttp.writes,["POST"]);
  // The original execute token must not authorize recovery or a retry.
  assert.equal((await lost(eq(oldReview))).status,409);
  lostHttp.failReadback=false;
  const recoveryReview=await (await lost(eq(eb))).json();assert.equal(recoveryReview.display.operation,"verify existing event only");
  const recovered=await (await lost(eq({...eb,action:"confirm",review:recoveryReview.review,token:recoveryReview.token}))).json();
  assert.equal(recovered.state,"confirmed");assert.deepEqual(lostHttp.writes,["POST"]);

 }finally{
  for(const pool of pools)await pool.end().catch(()=>undefined);
  await db.query(`DROP ROLE IF EXISTS "${writer}"`).catch(()=>undefined);
  await db.close();
  if(dispatcherCreated||archiverCreated){const clean=new pg.Client({connectionString:process.env.A2_TEST_DATABASE_URL});await clean.connect();try{if(dispatcherCreated)await clean.query(`DROP ROLE IF EXISTS "${dispatcher}"`);if(archiverCreated)await clean.query(`DROP ROLE IF EXISTS "${archiver}"`);}finally{await clean.end();}}
 }
});
