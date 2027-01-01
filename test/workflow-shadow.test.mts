import test from "node:test";
import assert from "node:assert/strict";
import type { Query } from "@/lib/jobs/queries";
import { readLegacyVisitSnapshot,LEGACY_VISIT_SNAPSHOT_SQL,type LegacyVisitSnapshot,type LegacyVisitRow } from "@/lib/platform/workflow/visit-evidence";
import { projectWorkflowShadow } from "@/lib/platform/workflow/projection";
import {invoiceProgress,quoteProgress} from "@/lib/jobs-app/financial-progress";
const id="a".repeat(32);
const scope={orgId:"oro",business:"emoro" as const,jobId:id};
const stamp="2027-01-05T10:00:00+11:00";
const row=(idSuffix:string,patch:Partial<LegacyVisitRow>={}):LegacyVisitRow=>({id:"visit-"+idSuffix,job_id:id,position:1,visit_date:"2027-01-05",visit_time:"10:00",event_id:"",inactive:false,...patch});
const snapshot=(patch:Partial<LegacyVisitSnapshot>={}):LegacyVisitSnapshot=>({job_id:id,business:"emoro",scheduled_at:null,completed_at:null,status:"New Work Order",visits:[],departures:[],leaves:[],bookings:[],...patch});
const p=(s:LegacyVisitSnapshot,extra:Partial<Parameters<typeof projectWorkflowShadow>[0]>={})=>projectWorkflowShadow({load:{kind:"available",snapshot:s},...extra});
const queryOf=(rows:LegacyVisitSnapshot[]):Query=>async <T,>(sql:string,params?:unknown[])=>{
 assert.equal(sql,LEGACY_VISIT_SNAPSHOT_SQL);assert.deepEqual(params,[id,"oro"]);assert.match(sql,/^SELECT/);return rows as T[];
};
test("read adapter returns exact job's existing rows via one fixed read",async()=>{const s=snapshot({visits:[row("1")]});assert.deepEqual(await readLegacyVisitSnapshot(queryOf([s]),scope),{kind:"available",snapshot:s});});
test("legacy adapter fails closed outside legacy org and refuses wrong brand or ambiguous canonical job",async()=>{
 const never:Query=async()=>{throw Error("should not read")};
 assert.deepEqual(await readLegacyVisitSnapshot(never,{...scope,orgId:"org-other"}),{kind:"hold",reason:"unsupported_scope"});
 for(const rows of [[],[snapshot(),snapshot()],[snapshot({business:"emporo"})]])assert.equal((await readLegacyVisitSnapshot(queryOf(rows),scope)).kind,"hold");
});
test("failed query never turns into empty visit history",async()=>{const got=await readLegacyVisitSnapshot(async()=>{throw Error("read failed")},scope);assert.equal(got.kind,"hold");assert.equal(projectWorkflowShadow({load:got}).action?.kind,"review_evidence");});
test("cross-brand booking metadata and mismatched child identities hold entire projection",async()=>{
 const s=snapshot({bookings:[{id:"booking-1",job_id:id,org_id:"oro",business:"emporo",legal_entity_id:"emporo",status:"confirmed",scheduled_start:stamp,revoked_at:null,first_notification_sent_at:null}]});
 assert.equal((await readLegacyVisitSnapshot(queryOf([s]),scope)).kind,"hold");
 assert.equal((await readLegacyVisitSnapshot(queryOf([snapshot({visits:[row("1",{job_id:"b".repeat(32)})]})]),scope)).kind,"hold");
});
test("same-day visits are separate IDs, never guessed by position/time",()=>{
 const got=p(snapshot({visits:[row("1"),row("2")]}),{access:{kind:"no_contact_required",accessConfirmed:true}});
 assert.deepEqual(got.action,{kind:"review_booking",visitIds:["visit-1","visit-2"]});
 assert.equal(got.visits.length,2);assert.equal(got.sends,false);assert.equal(got.writes,false);
});
test("departure attaches only by exact visit ID, leave for another visit doesn't close it",()=>{
 const s=snapshot({visits:[row("1"),row("2")],departures:[{job_id:id,notion_visit_id:"visit-1",departed_at:stamp}],leaves:[{job_id:id,visit_id:"visit-2",left_at:stamp,outcome:"Job complete"}]});
 const got=p(s);assert.equal(got.visits[0]?.state,"departed");assert.equal(got.visits[1]?.state,"left");assert.deepEqual(got.action,{kind:"close_visit",visitIds:["visit-1"]});
});
test("missing link or invalid dates hold rather than assume latest open visit",()=>{
 for(const s of [snapshot({visits:[row("1")],departures:[{job_id:id,notion_visit_id:"missing",departed_at:stamp}]}),snapshot({visits:[row("1",{visit_date:"2027-02-30"})]}),snapshot({scheduled_at:"2027-01-05T10:00"})])assert.equal(p(s).action?.kind,"review_evidence");
});
test("absence of verified access is not vacant; multiple possible contacts do not choose automatically",()=>{
 const s=snapshot({visits:[row("1")]});
 for(const access of [{kind:"unknown"} as const,{kind:"no_contact_required",accessConfirmed:false} as const,{kind:"key_access",keysReady:false} as const,{kind:"contact_required",verifiedCandidateIds:["a","b"],agreementRecorded:true} as const])assert.equal(p(s,{access}).action?.kind,"review_access");
});
test("booking card timestamp is not linked or delivery proof, even when date matches",()=>{
 const s=snapshot({visits:[row("1")],bookings:[{id:"booking-1",job_id:id,org_id:"oro",business:"emoro",legal_entity_id:"emoro",status:"confirmed",scheduled_start:stamp,revoked_at:null,first_notification_sent_at:stamp}]});
 assert.ok(p(s).holds.includes("booking_card_requires_visit_link"));assert.equal(p(s).action?.kind,"review_evidence");
});
const paid=invoiceProgress([{invoiceNumber:"FIXTURE_F",invoiceType:"Final",paidAt:"2027-01-01",sent:true}]);
test("aftercare for previously paid work never changes independent finance state",()=>{
 const s=snapshot({status:"Complete",visits:[row("2")]});const before=structuredClone(s);
 const got=p(s,{finance:paid,access:{kind:"no_contact_required",accessConfirmed:true}});
 assert.equal(got.work,"aftercare_or_remaining_work");assert.equal(got.finance,"paid");assert.equal(got.action?.kind,"review_booking");assert.deepEqual(s,before);
});
test("return needed on a completed visit remains visible even if invoice issued/paid",()=>{
 const s=snapshot({status:"Invoicing (final)",visits:[row("1")],leaves:[{job_id:id,visit_id:"visit-1",left_at:stamp,outcome:"Return Visit Needed"}]});
 const got=p(s,{finance:paid});assert.equal(got.action?.kind,"record_return_visit");assert.equal(got.work,"aftercare_or_remaining_work");assert.equal(got.finance,"paid");
});
test("completed return history with further left row does not invent unresolved obligation",()=>{
 const s=snapshot({status:"Complete",visits:[row("1"),row("2")],leaves:[{job_id:id,visit_id:"visit-1",left_at:stamp,outcome:"Return Visit Needed"},{job_id:id,visit_id:"visit-2",left_at:stamp,outcome:"Job complete"}]});
 assert.equal(p(s).action?.kind,"review_evidence");
});
test("inactive is not cancelled; conflicting open departure triggers review",()=>{
 const s=snapshot({visits:[row("1",{inactive:true})]});assert.equal(p(s).visits[0]?.state,"inactive");
 assert.equal(p({...s,departures:[{job_id:id,notion_visit_id:"visit-1",departed_at:stamp}]}).action?.kind,"review_evidence");
});
test("quote ambiguity and staged receipt remain separate from work scheduling",()=>{
 const s=snapshot({status:"Variation 1",visits:[row("1")]});
 const quote=quoteProgress("Variation 1",[{status:"accepted"}]);const finance=invoiceProgress([{invoiceNumber:"FIXTURE_D",invoiceType:"Deposit",paidAt:"2027-01-01",sent:true}]);
 const got=p(s,{quote,finance});assert.equal(got.action?.kind,"review_scope");assert.equal(got.finance,"partial");
 assert.equal(p(snapshot()).finance,"unknown");
});
test("closed job with active visit is evidence review; no reopening or auto charge",()=>{const got=p(snapshot({status:"Cancelled",visits:[row("1")]}),{finance:paid});assert.equal(got.action?.kind,"review_evidence");assert.equal(got.finance,"paid");});

test("new job and unknown custom status do not pretend that work is complete",()=>{ assert.equal(p(snapshot()).action?.kind,"review_scope"); assert.equal(p(snapshot({status:"New custom flag"})).action?.kind,"review_evidence"); assert.equal(p(snapshot({status:"New custom flag"})).work,"unknown");});

test("deposit or final invoice alone is not evidence that physical work finished",()=>{ for(const status of ["Invoicing (deposit)_received","Invoicing (Stage 2)","Invoicing (final)","Overdued"]){ const got=p(snapshot({status}),{finance:"partial"});assert.equal(got.work,"unknown");assert.equal(got.action?.kind,"review_work_completion"); }assert.equal(p(snapshot({status:"Aftercare"})).action?.kind,"review_scope");});

test("legacy abandoned departure claim sentinel is never an actual departure",()=>{const got=p(snapshot({visits:[row("1")],departures:[{job_id:id,notion_visit_id:"visit-1",departed_at:"2000-01-01T00:00:00Z"}]}));assert.equal(got.action?.kind,"review_evidence");assert.equal(got.visits[0]?.state,"schedule_recorded");assert.ok(got.holds.includes("departure_not_linked"));});
