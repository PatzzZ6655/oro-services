import assert from "node:assert/strict";
import test from "node:test";
import { workbenchNextStepLabel, toTrackerJobCard } from "@/lib/platform/workbench/job-facade";
import { evaluateJobRules } from "@/lib/platform/workbench/intelligence/rules";
import type { JobCoreRecord, WorkbenchEvidenceEvent } from "@/lib/platform/workbench/types";
const fixture: JobCoreRecord = {jobId:"11111111111141118111111111111111",business:"emoro",status:"Invoicing (final)",address:"12 Fictional Rd Testville",tenantName:"Fixture Customer",tenantPhone:"0491 570 006",tenantEmail:"fixture@example.test",scheduled:"2026-12-20T00:00:00Z",invoiceState:"sent",manualStatusConfirmed:true};
const event: WorkbenchEvidenceEvent = {source:"gmail",externalId:"fixture-msg",threadId:"fixture-thread",business:"emoro",boundJobId:fixture.jobId,summary:"Invoice correspondence",occurredAt:"2026-12-21T00:00:00Z",direction:"inbound"};
const rules=(job:JobCoreRecord)=>evaluateJobRules({job,evidence:[event],calendarEvents:[],now:"2026-12-31T00:00:00Z",dataStale:false});
test("advanced official job status never recommends sending a new intro or redoing an old visit",()=>{
 assert.equal(toTrackerJobCard(fixture).nextStep,"Review outstanding payment");
 const r=rules(fixture);assert.equal(r.officialStatus,fixture.status);assert.equal(r.currentBlocker,"Review outstanding payment");assert.equal(r.overdue,false);assert.ok(!r.missingSteps.includes("intro"));
 assert.equal(workbenchNextStepLabel({...fixture,status:"Invoicing (Stage 1)_received",invoiceState:"paid"}),"Review next project stage");
 assert.equal(workbenchNextStepLabel({...fixture,status:"Overdued",invoiceState:""}),"Review outstanding payment");
 assert.equal(workbenchNextStepLabel({...fixture,status:"Mark as Job Finish",invoiceState:""}),"Review completion and invoice");
 assert.equal(workbenchNextStepLabel({...fixture,status:"In Progress",invoiceState:""}),"Review work progress");
 assert.equal(workbenchNextStepLabel({...fixture,status:"In Progress (Contacting Tenant)"}),"Review access and booking");
 assert.equal(workbenchNextStepLabel({...fixture,status:"Awaiting Approval",quoteState:"sent"}),"Review quotation approval");
});
test("first contact remains available when a valid recipient and current stage warrant it",()=>{
 const newJob={...fixture,status:"New Work Order",scheduled:undefined,invoiceState:undefined};
 assert.equal(workbenchNextStepLabel(newJob),"Send intro email");assert.ok(rules(newJob).missingSteps.includes("intro"));
 assert.notEqual(workbenchNextStepLabel({...newJob,emailThreadId:"fixture-thread"}),"Send intro email");
 assert.notEqual(workbenchNextStepLabel({...newJob,tenantEmail:""}),"Send intro email");
 assert.notEqual(workbenchNextStepLabel({...newJob,status:"Scheduled",scheduled:"2027-01-04T00:00:00Z"}),"Send intro email");
});

test("routine same-address correspondence stays unbound but does not masquerade as an urgent safety alert",async()=>{
 const {reconcileWorkbenchEvidence}=await import("@/lib/platform/workbench/reconcile");
 const jobs=[{...fixture,status:"Quoting",priority:""},{...fixture,jobId:"22222222222242228222222222222222",status:"In Progress",priority:""}];
 const ambiguous={...event,boundJobId:undefined,address:fixture.address,summary:"Invoice correspondence"};
 const rec=(e:WorkbenchEvidenceEvent,rows=jobs)=>reconcileWorkbenchEvidence({jobs:rows,evidence:[e],calendarEvents:[],cursors:[],now:"2026-12-31T00:00:00Z"});
 const r=rec(ambiguous);assert.equal(r.matches[0]?.matchStatus,"ambiguous_manual");assert.equal(r.matches[0]?.matchedJobId,null);assert.equal(r.reviewItems.find(i=>i.kind==="ambiguous_match")?.priority,"normal");
 assert.equal(rec({...ambiguous,summary:"Urgent gas leak"}).reviewItems.find(i=>i.kind==="ambiguous_match")?.priority,"urgent");
 assert.equal(rec(ambiguous,[{...jobs[0]!,priority:"Urgent safety"},jobs[1]!]).reviewItems.find(i=>i.kind==="ambiguous_match")?.priority,"urgent");
});
