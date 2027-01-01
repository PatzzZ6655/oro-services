import test from "node:test";
import assert from "node:assert/strict";
import {compareWorkflowSurfaces,loadIsolatedWorkflowDiagnostic} from "@/lib/platform/workflow/surface-diagnostic";
import type {LegacyVisitSnapshot} from "@/lib/platform/workflow/visit-evidence";
import type {JobCoreRecord} from "@/lib/platform/workbench/types";
import type {CalendarVisitRow} from "@/lib/jobs-app/calendar-feed";
import {reviewProviderEvidence,type ProviderJobLink,type VerifiedIncomingSource} from "@/lib/platform/workflow/intake-evidence";
import {parseBricksAgent} from "@/lib/platform/billing/bricks";
import {normalizeGmailMessage} from "@/lib/platform/workbench/connectors/gmail-adapter";
import {matchEvidenceToJobs} from "@/lib/platform/workbench/reconcile";
const id="a".repeat(32);
const scope={orgId:"oro",business:"emoro" as const,jobId:id};
const job:JobCoreRecord={jobId:id,business:"emoro",status:"Complete",address:"Example Property",tenantName:"Fictional",tenantPhone:"",invoiceState:"paid",quoteState:"accepted",createdAt:"2027-01-01T01:00:00Z"};
const snapshot:LegacyVisitSnapshot={job_id:id,business:"emoro",status:"Complete",scheduled_at:"2027-01-06T10:00",completed_at:"2027-01-01",
 visits:[{id:"fixture-return",job_id:id,position:2,visit_date:"2027-01-06",visit_time:"10:00",event_id:"",inactive:false}],departures:[],leaves:[],bookings:[]};
const calendarRow:CalendarVisitRow={job_id:id,business:"emoro",status:"Complete",contact_state:"vacant_key_pickup",address:"Example Property",title:"Fixture repair",tenants:"",schedule_name:"",schedule_phone:"",job_event:"",scheduled_end:"",visit_id:"fixture-return",visit_date:"2027-01-06",visit_time:"10:00",visit_event:"",position:"2"};
const input={scope,job,detail:{status:"Complete",hasTenantPhone:false},calendarRows:[calendarRow],snapshot:{kind:"available" as const,snapshot},access:{kind:"no_contact_required" as const,accessConfirmed:true},now:new Date("2027-01-01T06:00:00Z")};
test("existing Today, detail, workbench and calendar functions exercised against same fictional return visit, independent finance unchanged",()=>{
 const original=structuredClone(input);
 const got=compareWorkflowSurfaces(input);
 assert.equal(got.legacy.todayLabel,null);
 assert.equal(got.legacy.workbenchLabel,"Review job status");
 assert.deepEqual(got.legacy.calendarIds,["fixture-return"]);
 assert.equal(got.candidate.summary.work,"aftercare_or_remaining_work");
 assert.equal(got.candidate.summary.finance,"paid");
 assert.equal(got.candidate.summary.nextLabel,"Review booking");
 assert.deepEqual(got.candidate.summary.visitIds,["fixture-return"]);
 assert.ok(got.differences.includes("today_visibility_or_action_differs"));
 assert.equal(got.sends,false);assert.equal(got.writes,false);
 assert.deepEqual(input,original);
 assert.ok(!JSON.stringify(got).includes("Fictional"));assert.ok(!JSON.stringify(got).includes("Example Property"));
});
test("historical left visit excluded from candidate calendar projection; existing old calendar card reported as difference",()=>{
 const got=compareWorkflowSurfaces({...input,snapshot:{kind:"available",snapshot:{...snapshot,leaves:[{job_id:id,visit_id:"fixture-return",left_at:"2027-01-06T11:00:00+11:00",outcome:"Job complete"}]}}});
 assert.ok(got.differences.includes("calendar_visit_identity_differs"));assert.equal(got.candidate.calendar.length,0);
});
test("unknown finance never converted to no invoice and stale surface revision not silently combined",()=>{
 const got=compareWorkflowSurfaces({...input,job:{...job,invoiceState:undefined}});
 assert.equal(got.candidate.summary.finance,"unknown");
 assert.throws(()=>compareWorkflowSurfaces({...input,detail:{status:"In Progress"}}),/revision differs/);
 assert.throws(()=>compareWorkflowSurfaces({...input,calendarRows:[{...calendarRow,business:"emporo"}]}),/single verified/);
});
test("diagnostic DB entry rejects real or unverified identity before requesting job data",async()=>{
 let calls=0;
 await assert.rejects(loadIsolatedWorkflowDiagnostic(async <T,>()=>{calls++;return [{valid:false}] as T[];},input),/fixture-only/);
 assert.equal(calls,1);
});
const provider:VerifiedIncomingSource={orgId:"demo",legalEntityId:"emoro",agencyId:"agency-fixture",assignmentId:"contractor-fixture",provider:"bricks-agent",assignment:"verified",sourceVerified:true,messageId:"msg-a"};
const msg=(n:string,ref:string,accepted=false)=>({from:"provider@bricksandagent.com",subject:accepted?"Work order for the job ("+n+")":"Quote request ("+n+")",body:"Reference Number: "+ref+"\nRecurring job\nWarranty Job\nPrior Work Order:\nFictional property"});
const links:ProviderJobLink[]=[{...provider,providerJobNumber:"12345001",jobId:"job-wall"}];
test("anonymized real intake sequence: same provider job, different document reference; link evidence, never claim booking/payment",()=>{
 const request=reviewProviderEvidence(provider,msg("12345001","REFALPHA"),links);
 const order=reviewProviderEvidence({...provider,messageId:"msg-b"},msg("12345001","REFBETA",true),links);
 assert.equal(request.kind,"link_evidence");assert.equal(order.kind,"link_evidence");assert.equal(order.jobId,request.jobId);assert.notEqual(request.reference,order.reference);
 assert.equal(order.createsJob,false);assert.equal(order.changesFinance,false);assert.equal(order.sends,false);
});
test("same address with different provider jobs stays separate; blank warranty/recurring labels do not infer follow-up",()=>{
 const got=reviewProviderEvidence(provider,msg("12345002","REFGAMMA"),links);
 assert.equal(got.kind,"review_new_work");assert.equal(got.jobId,undefined);
 assert.equal(got.createsJob,false);assert.equal(got.changesFinance,false);
});
test("forwarded report / work order not ours is never a new job; other company and unverified sender hold",()=>{
 for(const source of [{...provider,assignment:"not_ours" as const},{...provider,sourceVerified:false},{...provider,legalEntityId:"emporo"}, {...provider,assignmentId:"other-contractor"}]){
  const got=reviewProviderEvidence(source,msg("12345001","REFALPHA",true),links);assert.ok(["not_ours","review_identity"].includes(got.kind));assert.equal(got.createsJob,false);
 }
 assert.equal(reviewProviderEvidence(provider,{from:"provider@bricksandagent.com",subject:"QUOTE ACCEPTED",body:"Reference Number: REFALPHA"},links).kind,"review_identity");
});
test("actual old parser and evidence reconciler remain conservative when same site is ambiguous; do not force selection",()=>{
 const m=msg("12345001","REFBETA",true);
 assert.equal(parseBricksAgent(m)?.jobNumber,"12345001");
 const evidence=normalizeGmailMessage({id:"fixture-msg",threadId:"fixture-thread",from:m.from,to:"info.emoro@example.test",subject:m.subject,snippet:"",body:m.body,occurredAt:"2027-01-01T01:00:00Z"},"emoro");
 const jobs=[{...job,jobId:"wall-fixture",workOrderNumber:"12345001"},{...job,jobId:"toilet-fixture",workOrderNumber:"12345002"}];
 const match=matchEvidenceToJobs({...evidence,address:"Example Property"},jobs);
 assert.equal(match.matchStatus,"ambiguous_manual");assert.equal(match.matchedJobId,null);
 assert.equal(reviewProviderEvidence(provider,m,links).jobId,"job-wall");
});
