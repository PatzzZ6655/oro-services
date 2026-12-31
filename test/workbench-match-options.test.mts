import test from "node:test";
import assert from "node:assert/strict";
import {matchEvidenceToJobs,reconcileWorkbenchEvidence} from "@/lib/platform/workbench/reconcile";
import {withMatchOptions} from "@/lib/platform/workbench/match-options";
import {buildWorkbenchSnapshot} from "@/lib/platform/workbench/aggregator";
import {a12Snapshot} from "@/lib/platform/workbench/a12/sync";
import {emptyA12State} from "@/lib/platform/workbench/a12/store";
import type {JobCoreRecord,WorkbenchEvidenceEvent} from "@/lib/platform/workbench/types";

const now="2026-12-31T01:00:00Z";
const first:JobCoreRecord={jobId:"synthetic-1",business:"emoro",address:"1 Synthetic Street",tenantName:"Synthetic One",tenantPhone:"0412345678",status:"Quoting",title:"Synthetic scope A",createdAt:now,workOrderNumber:"EMB-FIXTURE1",emailThreadId:"fixture-thread"};
const second:JobCoreRecord={...first,jobId:"synthetic-2",business:"emporo",status:"Complete",title:"Synthetic scope B",emailThreadId:"fixture-thread-2",workOrderNumber:"EMP-FIXTURE2"};
const event=(patch:Partial<WorkbenchEvidenceEvent>={}):WorkbenchEvidenceEvent=>({source:"gmail",externalId:"fixture-message",business:"emoro",threadId:"",summary:"Synthetic fixture",occurredAt:now,...patch});
test("a unique weak candidate is not verified; exact identity may match, conflicting exact references remain unresolved",()=>{
 for(const e of [event({address:first.address}),event({contactName:first.tenantName}),event({contactPhone:first.tenantPhone})]){
  const m=matchEvidenceToJobs(e,[first]);assert.equal(m.matchStatus,"ambiguous_manual");assert.equal(m.matchedJobId,null);assert.deepEqual(m.candidateJobIds,[first.jobId]);
 }
 assert.equal(matchEvidenceToJobs(event({threadId:first.emailThreadId}),[first]).matchedJobId,first.jobId);
 assert.equal(matchEvidenceToJobs(event({workOrderNumber:first.workOrderNumber}),[first]).matchedJobId,first.jobId);
 const conflict=matchEvidenceToJobs(event({boundJobId:first.jobId,workOrderNumber:second.workOrderNumber}),[first,second]);assert.equal(conflict.matchStatus,"ambiguous_manual");assert.equal(conflict.matchedJobId,null);
 assert.equal(matchEvidenceToJobs(event({contactName:"Unknown"}),[{...first,tenantName:"Unknown"}]).matchStatus,"unmatched");
 const pending=reconcileWorkbenchEvidence({jobs:[first],evidence:[event({address:first.address,claimsBooked:true})],calendarEvents:[],cursors:[],now});
 assert.equal(pending.unverifiedJobIds.includes(first.jobId),false);assert.equal(pending.reviewItems.find(i=>i.kind==="booking_conflict")?.jobId,null);
});
test("the preview and durable review show only verified snapshot candidates with brand, status, reasons, never contact details",()=>{
 const e=event({address:first.address}),jobs=[first,second],input={jobs,evidence:[e],calendarEvents:[],cursors:[],now};
 const r=reconcileWorkbenchEvidence(input);
 assert.equal(r.matches[0].matchedJobId,null);
 const original=r.reviewItems.find(i=>i.kind==="ambiguous_match")!;
 const options=withMatchOptions([original],jobs,[e])[0].matchOptions!;
 assert.deepEqual(options.map(v=>v.business),["emoro","emporo"]);
 assert.ok(options.every(v=>v.reasons.includes("Similar property address")));
 assert.ok(options[1].reasons.includes("Different company — verify"));
 assert.ok(options[1].status.toLowerCase().includes("complete"));assert.equal(options[1].title,"Synthetic scope B");assert.ok(options[1].createdLabel);
 for(const option of options){assert.ok(!("tenantName" in option));assert.ok(!("tenantPhone" in option));assert.ok(option.jobHref.includes("business="+option.business));}
 assert.equal(original.matchOptions,undefined);
 const view=buildWorkbenchSnapshot(input);
 assert.deepEqual(view.review.items.find(i=>i.kind==="ambiguous_match")?.matchOptions,options);
 const state={...emptyA12State(),jobs,evidence:[e],reviews:r.reviewItems};
 assert.deepEqual(a12Snapshot(state,"all",now).review.items.find(i=>i.kind==="ambiguous_match")?.matchOptions,options);
 assert.deepEqual(withMatchOptions([{...original,evidenceSnapshotHash:"stale"}],jobs,[e])[0].matchOptions,[]);
 assert.deepEqual(withMatchOptions([original],jobs,[])[0].matchOptions,[]);
 assert.equal(withMatchOptions([{...original,payload:{...original.payload,candidateJobIds:[first.jobId,"not-a-job"]}}],jobs,[e])[0].matchOptions?.length,1);
});
