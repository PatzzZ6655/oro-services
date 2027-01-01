import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {createWorkflowFixtureStore} from "./workflow-fixture-store";
import {executeVisitCommand,type WorkflowActor,type VisitCommand} from "@/lib/platform/workflow/authority";
import {createWorkflowSchedulePost} from "@/lib/platform/workflow/schedule-http";
import {signJobsSession,JOBS_COOKIE} from "@/lib/jobs-app/session";
import type {CaseFacts} from "@/lib/platform/workflow/work-scope";
test("isolated PG: legacy tables fenced across alias and writer paths, atomic commands, no destructive rollback",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["058_booking_cards.sql"]});
 try{
  const id="a".repeat(32),alias="b".repeat(32),other="c".repeat(32);
  const scope={orgId:"proof-org",legalEntityId:"emoro",jobId:id};
  const facts:CaseFacts={identity:scope,revision:0,items:[{...scope,id:"w",description:"Fictional work",authority:"approved",approvalRef:"fixture-approved",progress:"not_started",charging:"chargeable",blockers:[],reportRequired:false}],visits:[]};
  for(const key of [id,alias,other])await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','Fixture','New Work Order','has_contact')",[key]);
  await db.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date) VALUES('old-v',$1,1,'2027-01-01'),('alias-v',$2,1,'2027-01-01'),('other-v',$3,1,'2027-01-01')",[id,alias,other]);
  // The fixture has a strict ephemeral local target gate; never applied to production.
  await db.query(readFileSync(new URL("./fixtures/workflow-authority.sql",import.meta.url),"utf8"));
  await db.query("INSERT INTO workflow_fixture.case_state(org_id,entity_id,job_id,phase,authority_revision,case_revision,facts) VALUES($1,$2,$3,'legacy',0,0,$4::jsonb)",[scope.orgId,scope.legalEntityId,id,JSON.stringify(facts)]);
  await db.query("INSERT INTO workflow_fixture.alias(alias_id,org_id,entity_id,job_id) VALUES($1,$2,$3,$4)",[alias,scope.orgId,scope.legalEntityId,id]);
  // Before preparation old path works on the target.
  await db.query("UPDATE platform.job_visits SET visit_date='2027-01-02' WHERE id='old-v'");
  await db.query("UPDATE workflow_fixture.case_state SET phase='prepared',authority_revision=1 WHERE job_id=$1",[id]);
  const history=await db.query("SELECT * FROM platform.job_visits WHERE job_id IN ($1,$2) ORDER BY id",[id,alias]);
  // Preparing is already a fence. A job-level date or alias cannot bypass it.
  await assert.rejects(db.query("DELETE FROM platform.job_visits WHERE job_id=$1",[alias]),/fenced/);
  await assert.rejects(db.query("UPDATE platform.jobs SET scheduled_at='2027-01-03' WHERE notion_id=$1",[id]),/fenced/);
  await db.query("UPDATE workflow_fixture.case_state SET phase='active',authority_revision=2 WHERE job_id=$1",[id]);
  for(const [sql,params] of [
   ["DELETE FROM platform.job_visits WHERE job_id=$1",[id]],
   ["UPDATE platform.job_visits SET job_id=$1 WHERE id='alias-v'",[other]],
   ["INSERT INTO platform.job_visits(id,job_id,position,visit_date) VALUES('alias-new',$1,2,'2027-01-03')",[alias]],
   ["INSERT INTO platform.departures(job_id,visit_number,departed_at) VALUES($1,1,'2027-01-03T10:00:00+11:00')",[id]],
   ["INSERT INTO platform.leaves(visit_id,job_id,outcome,left_at) VALUES('leave',$1,'done','2027-01-03T11:00:00+11:00')",[id]],
   ["INSERT INTO platform.booking_cards(org_id,legal_entity_id,business,job_id,token_hash,scheduled_start,scheduled_end) VALUES('oro','emoro','emoro',$1,'fixture','2027-01-03T10:00:00+11:00','2027-01-03T11:00:00+11:00')",[alias]],
   ["TRUNCATE platform.job_visits",[]]
  ] as [string,unknown[]][])await assert.rejects(db.query(sql,params),/fenced/);
  await db.query("UPDATE platform.job_visits SET visit_date='2027-02-01' WHERE id='other-v'");
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits WHERE job_id IN ($1,$2) ORDER BY id",[id,alias]),history);
  const store=createWorkflowFixtureStore(db.query);
  const actor:WorkflowActor={scope,actorId:"fixture-staff",canEditVisit:true};
  const add:VisitCommand={intentId:"create",expectedAuthorityRevision:2,expectedCaseRevision:0,change:{kind:"add",visitId:"new-v",itemIds:["w"]}};
  const [a,b]=await Promise.all([executeVisitCommand(store,actor,add),executeVisitCommand(store,actor,add)]);
  assert.deepEqual(a,b);
  assert.equal((await db.query("SELECT * FROM workflow_fixture.receipt")).length,1);
  await executeVisitCommand(store,actor,{intentId:"access",expectedAuthorityRevision:2,expectedCaseRevision:1,change:{kind:"record_access",visitId:"new-v",expectedVisitRevision:0,reason:"Confirmed",evidenceRef:"fictional agreement"}});
  const book:VisitCommand={intentId:"book",expectedAuthorityRevision:2,expectedCaseRevision:2,change:{kind:"reschedule",visitId:"new-v",expectedVisitRevision:1,date:"2027-01-05",agreed:true,reason:"Confirmed"}};
  // Use the real transaction runner to inject a failure AFTER tentative write.
  const before=await db.query("SELECT * FROM workflow_fixture.case_state");
  await assert.rejects(executeVisitCommand({withLockedCase:(s,fn)=>store.withLockedCase(s,async tx=>{await fn(tx);throw Error("forced transaction rollback")})},actor,book),/forced transaction rollback/);
  assert.deepEqual(await db.query("SELECT * FROM workflow_fixture.case_state"),before);
  assert.equal((await db.query("SELECT * FROM workflow_fixture.receipt")).length,2);
  assert.equal((await db.query("SELECT * FROM workflow_fixture.calendar_intent")).length,0);
  await executeVisitCommand(store,actor,book);
  assert.equal((await db.query("SELECT * FROM workflow_fixture.calendar_intent")).length,1);
  await assert.rejects(executeVisitCommand(store,{...actor,scope:{...scope,legalEntityId:"emporo"}},book),/unavailable|identity/);
  // Actual HTTP request and signed Jobs session use the same real scoped transaction.
  process.env.JOBS_SESSION_SECRET="fixture-secret-isolated-only";
  process.env.JOBS_ALLOWED_EMAILS="fixture@example.test";
  const cookie=JOBS_COOKIE+"="+await signJobsSession("fixture@example.test");
  const post=createWorkflowSchedulePost({store,resolveActor:async(email,business,jobId)=>email==="fixture@example.test"&&business==="emoro"&&jobId===id?actor:null});
  const payload={mode:"workflow",business:"emoro",jobId:id,notify:false,intentId:"new-time",expectedAuthorityRevision:2,expectedCaseRevision:3,change:{kind:"reschedule",visitId:"new-v",expectedVisitRevision:2,date:"2027-01-06",time:"afternoon",agreed:false,reason:"Fixture reschedule"}};
  const request=(body:unknown)=>new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{cookie,origin:"https://fixture.example.test","content-type":"application/json"},body:JSON.stringify(body)});
  const moved=await post(request(payload));assert.equal(moved.status,200);const response=await moved.json();assert.equal(response.sends,false);
  assert.deepEqual(await (await post(request(payload))).json(),response);
  assert.equal((await post(request({...payload,business:"emporo"}))).status,403);
  const updated=await db.query<{facts:CaseFacts}>("SELECT facts FROM workflow_fixture.case_state WHERE job_id=$1",[id]);
  assert.equal(updated[0]?.facts.visits[0]?.time,"afternoon");
  assert.equal(updated[0]?.facts.visits[0]?.status,"proposed");
  assert.equal((await db.query("SELECT * FROM workflow_fixture.receipt")).length,4);
  await db.query("UPDATE workflow_fixture.case_state SET phase='hold',authority_revision=3 WHERE job_id=$1",[id]);
  await assert.rejects(db.query("UPDATE workflow_fixture.case_state SET phase='legacy',authority_revision=4 WHERE job_id=$1",[id]),/cannot fall back/);
  await assert.rejects(db.query("DELETE FROM platform.job_visits WHERE job_id=$1",[alias]),/fenced/);
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits WHERE job_id IN ($1,$2) ORDER BY id",[id,alias]),history);
  assert.equal((await db.query("SELECT * FROM workflow_fixture.receipt")).length,4);
 }finally{await db.close()}
});
