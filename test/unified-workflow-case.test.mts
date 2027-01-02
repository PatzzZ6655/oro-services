import test from "node:test";
import assert from "node:assert/strict";
import { editVisitFacts,projectWorkCase,type CaseFacts,type WorkItem,type WorkVisit } from "@/lib/platform/workflow/work-scope";
import {previewWorkDraft,type VerifiedPriceGroup,type BilledAllocation} from "@/lib/platform/workflow/draft-from-work";
import {reviewLibraryPrice,type PriceDocumentIdentity} from "@/lib/platform/service-catalogue/library-review";
import {initialServiceVersions,type PriceSelection} from "@/lib/platform/service-catalogue/library";
const scope={orgId:"oro",legalEntityId:"emoro",jobId:"fixture-job"};
const item=(id:string,patch:Partial<WorkItem>={}):WorkItem=>({...scope,id,description:"Fictional work "+id,authority:"approved",approvalRef:"quote-v1",progress:"not_started",charging:"chargeable",payerId:"payer",blockers:[],reportRequired:false,...patch});
const visit=(id:string,ids:string[],patch:Partial<WorkVisit>={}):WorkVisit=>({...scope,id,itemIds:ids,status:"needs_booking",access:"unverified",revision:0,history:[],...patch});
const facts=(items:WorkItem[],visits:WorkVisit[]=[]):CaseFacts=>({identity:scope,revision:0,items,visits});
test("partial completion with materials blocker leaves only remaining work visible",()=>{
 const f=facts([item("a",{progress:"complete"}),item("b",{blockers:[{id:"b1",reason:"materials",resolved:false}]})]);
 assert.deepEqual(projectWorkCase(f,scope),{work:"partially_complete",next:"review_blockers",visitIds:[],itemIds:["b"],financeIndependent:true});
});
test("blocked work does not prevent a separately approved item from being attended",()=>{
 const f=facts([item("a"),item("b",{blockers:[{id:"block",reason:"approval",resolved:false}]})],[visit("v",["a","b"],{status:"booked",access:"verified"})]);
 const got=projectWorkCase(f,scope);assert.equal(got.next,"attend");assert.deepEqual(got.itemIds,["a"]);
});
test("unapproved extra scope is not automatically booked",()=>{
 const f=facts([item("a",{progress:"complete"}),item("b",{authority:"proposed",approvalRef:undefined})]);
 assert.equal(projectWorkCase(f,scope).next,"review_scope");assert.throws(()=>editVisitFacts(f,scope,0,{kind:"add",visitId:"v",itemIds:["b"]}),/authorised remaining/);
});
test("explicit extra visit for same scope allowed; accidental duplicate held",()=>{
 const f=facts([item("a")],[visit("v",["a"])]);
 assert.throws(()=>editVisitFacts(f,scope,0,{kind:"add",visitId:"v2",itemIds:["a"]}),/additional visit/);
 const next=editVisitFacts(f,scope,0,{kind:"add",visitId:"v2",itemIds:["a"],additionalReason:"return for painting after drying"});
 assert.equal(next.visits.length,2);assert.equal(projectWorkCase(next,scope).next,"choose_visit");
});
test("reschedule retains identity and history; cancel only selected visit",()=>{
 const f=facts([item("a"),item("b")],[visit("v",["a"],{status:"booked",date:"2027-01-05",access:"verified"}),visit("v2",["b"])]);
 const moved=editVisitFacts(f,scope,0,{kind:"reschedule",visitId:"v",expectedVisitRevision:0,date:"2027-01-06",agreed:false,reason:"occupant requested"});
 assert.equal(moved.visits[0]?.status,"proposed");assert.equal(moved.visits[0]?.history[0]?.date,"2027-01-05");
 const cancelled=editVisitFacts(moved,scope,1,{kind:"cancel",visitId:"v",expectedVisitRevision:1,reason:"no longer needed"});
 assert.equal(cancelled.visits[0]?.status,"cancelled");assert.equal(cancelled.visits[1]?.status,"needs_booking");
});
test("no-access, depart, on-site and complete follow the existing visit identity",()=>{
 const booked=facts([item("a")],[visit("v",["a"],{status:"booked",date:"2027-01-05",time:"morning",access:"verified",appointmentEvidenceRef:"call"})]);
 const departed=editVisitFacts(booked,scope,0,{kind:"depart",visitId:"v",expectedVisitRevision:0,reason:"left yard"});
 assert.equal(departed.visits[0]?.status,"departed");
 const onsite=editVisitFacts(departed,scope,1,{kind:"arrive",visitId:"v",expectedVisitRevision:1,reason:"arrived"});
 assert.equal(onsite.visits[0]?.status,"on_site");
 const done=editVisitFacts(onsite,scope,2,{kind:"complete",visitId:"v",expectedVisitRevision:2,reason:"work recorded"});
 assert.equal(done.visits[0]?.status,"complete");
 const vacant=facts([item("a")],[visit("v",["a"],{status:"booked",date:"2027-01-05",access:"unverified"})]);
 const missed=editVisitFacts(vacant,scope,0,{kind:"record_no_access",visitId:"v",expectedVisitRevision:0,reason:"no key and no answer"});
 assert.equal(missed.visits[0]?.status,"no_access");
 const arrived=editVisitFacts(editVisitFacts(booked,scope,0,{kind:"depart",visitId:"v",expectedVisitRevision:0,reason:"left yard"}),scope,1,{kind:"arrive",visitId:"v",expectedVisitRevision:1,reason:"arrived"});
 const refused=editVisitFacts(arrived,scope,2,{kind:"record_no_access",visitId:"v",expectedVisitRevision:2,reason:"tenant refused entry"});
 assert.equal(refused.visits[0]?.status,"no_access");
 assert.equal(refused.items[0]?.progress,"not_started");
 assert.equal(projectWorkCase(refused,scope).next,"book_visit");
 assert.throws(()=>editVisitFacts(done,scope,3,{kind:"depart",visitId:"v",expectedVisitRevision:3,reason:"again"}),/current revision/);
});
test("stale revision, wrong org, access not verified, completed attendance all hold",()=>{
 const f=facts([item("a")],[visit("v",["a"])]);
 const change={kind:"reschedule" as const,visitId:"v",expectedVisitRevision:0,date:"2027-01-07",agreed:true,reason:"agreed"};
 assert.throws(()=>editVisitFacts(f,scope,1,change),/changed/);
 assert.throws(()=>editVisitFacts(f,{...scope,orgId:"other"},0,change),/identity/);
 assert.throws(()=>editVisitFacts(f,scope,0,change),/access/);
 assert.throws(()=>editVisitFacts(facts([item("a")],[visit("v",["a"],{status:"complete"})]),scope,0,change),/current revision/);
});
test("repair complete without optional report, required report remains review",()=>{
 assert.equal(projectWorkCase(facts([item("a",{progress:"complete"})]),scope).next,"review_completion");
 assert.equal(projectWorkCase(facts([item("a",{progress:"complete",reportRequired:true})]),scope).next,"review_report");
});
const identity:PriceDocumentIdentity={orgId:scope.orgId,business:"emoro",jobId:scope.jobId,documentKind:"general_invoice",asOf:"2027-01-01"};
const selection:PriceSelection={orgId:"oro",billingEntity:"emoro",asOf:identity.asOf,attendances:[{attendanceId:"v",serviceIds:["emb-handy-general-labour"],handymanMinutes:30}],items:[],custom:[]};
const reviewed=reviewLibraryPrice(identity,selection,initialServiceVersions);
const group:VerifiedPriceGroup={...scope,id:"group-A",payerId:"payer",itemIds:["a"],workRevision:0,reviewedPriceHash:reviewed.reviewHash};
const source=()=>facts([item("a",{progress:"complete"})],[visit("v",["a"],{status:"complete"})]);
const preview=(overrides:Partial<Parameters<typeof previewWorkDraft>[0]>={})=>previewWorkDraft({facts:source(),scope,group,chosen:["a"],kind:"invoice",identity,selection,versions:initialServiceVersions,priorAllocations:[],...overrides});
test("actual work produces draft narrative and uses existing approved price engine",()=>{
 const f=source();const original=structuredClone(f);
 const p=preview({facts:f});assert.equal(p.snapshot.totalIncGstCents,12000);assert.deepEqual(p.narrative.completed,["Fictional work a"]);assert.equal(p.draftOnly,true);assert.equal(p.writes,false);assert.equal(p.sends,false);assert.deepEqual(f,original);
});
test("partial group, wrong payer and uncompleted/unapproved/no-charge work hold",()=>{
 assert.throws(()=>preview({group:{...group,itemIds:["a","b"]}}),/Partial group/);
 assert.throws(()=>preview({group:{...group,payerId:"neighbour"}}),/payer/);
 assert.throws(()=>preview({facts:{...source(),revision:1}}),/verified billing group/);
 for(const a of [item("a"),item("a",{authority:"proposed",progress:"complete",approvalRef:undefined}),item("a",{progress:"complete",charging:"no_charge"})])
  assert.throws(()=>preview({facts:facts([a],[visit("v",["a"],{status:"complete"})])}),/approved, completed/);
});
test("a fresh group ID cannot re-bill the same work; existing reservation holds",()=>{
 const prior:BilledAllocation={...scope,id:"doc",groupId:"old",workItemIds:["a"],attendanceIds:["v"],amountIncGstCents:12000,state:"reserved"};
 assert.throws(()=>preview({priorAllocations:[prior]}),/twice/);
 assert.throws(()=>preview({priorAllocations:[{...prior,workItemIds:["another"],state:"issued"}]}),/attendance/);
});
test("new price review needed if minutes or effective rate changed",()=>{
 assert.throws(()=>preview({selection:{...selection,attendances:[{...selection.attendances[0]!,handymanMinutes:90}]}}),/reviewed pricing/);
 assert.throws(()=>preview({selection:{...selection,attendances:[{...selection.attendances[0]!,attendanceId:"unrelated"}]}}),/not linked/);
});
test("accepted quote frozen; latest rate or changed input cannot silently reprice",()=>{
 const qIdentity={...identity,documentKind:"quote" as const};
 const old=reviewLibraryPrice(qIdentity,selection,initialServiceVersions);
 const approved={...group,approvedQuote:{identity:qIdentity,snapshot:old.snapshot,reviewHash:old.reviewHash,quoteRevisionRef:"quote-v1"}};
 const got=preview({group:approved,selection:{...selection,attendances:[{...selection.attendances[0]!,handymanMinutes:120}]},versions:[]});
 assert.equal(got.snapshot.totalIncGstCents,12000);assert.equal(got.pricingSource,"accepted_quote");
 assert.throws(()=>preview({facts:facts([item("a",{progress:"complete",approvalRef:"another-approval"})],[visit("v",["a"],{status:"complete"})]),group:approved}),/snapshot/);
 assert.throws(()=>preview({group:{...approved,approvedQuote:{...approved.approvedQuote,snapshot:{...old.snapshot,totalIncGstCents:1}}}}),/snapshot/);
});
test("minor work invoice does not require a report or previous quote, but aftercare is not silently chargeable",()=>{
 assert.equal(preview().kind,"invoice");
 const aftercare=item("a",{progress:"complete",charging:"undecided"});
 assert.throws(()=>preview({facts:facts([aftercare],[visit("v",["a"],{status:"complete"})])}),/explicitly chargeable/);
});
test("quote preview can estimate a visit without making any appointment",()=>{
 const qIdentity={...identity,documentKind:"quote" as const};
 const estimate={...selection,attendances:[{...selection.attendances[0]!,attendanceId:"estimated-v"}]};
 const qReview=reviewLibraryPrice(qIdentity,estimate,initialServiceVersions);
 const p=preview({kind:"quote",identity:qIdentity,selection:estimate,group:{...group,reviewedPriceHash:qReview.reviewHash,estimateAttendanceIds:["estimated-v"]},facts:facts([item("a",{authority:"proposed",approvalRef:undefined})])});
 assert.equal(p.kind,"quote");assert.deepEqual(p.visitIds,[]);assert.deepEqual(p.narrative.completed,[]);assert.equal(p.snapshot.totalIncGstCents,12000);
});
