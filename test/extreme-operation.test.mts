import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initialServiceVersions,priceLibrarySelection,type AttendanceSelection} from "@/lib/platform/service-catalogue/library";
import {reviewLibraryPrice,requireReviewedLibraryPrice} from "@/lib/platform/service-catalogue/library-review";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {emptyFieldDraft,saveFieldDraft,readFieldDraft,listFieldDrafts} from "@/lib/platform/reports/plumbing/field-draft-store";
import {upsertInvoice} from "@/lib/platform/store";
import {writeInvoiceWithLifecycle} from "@/lib/platform/invoices/lifecycle-write";
const p="emp-plumb-general-first-hour",h="emb-handy-general-labour",h2="emb-handy-door-hardware";
const identity={orgId:"oro",business:"emoro" as const,jobId:"a".repeat(32),documentKind:"general_invoice" as const,asOf:"2027-01-02"};
const base={orgId:identity.orgId,billingEntity:identity.business,asOf:identity.asOf,items:[],custom:[]};
const price=(attendances:readonly AttendanceSelection[])=>priceLibrarySelection({...base,attendances},initialServiceVersions);
test("All 1–1440 minute boundaries and mixed attendance prices reconcile to independently calculated exact cents",()=>{
 for(let n=1;n<=1440;n++){
  const plumber=15000+3000*Math.max(0,Math.ceil((n-30)/15));
  const handyman=12000+2200*Math.max(0,Math.ceil((n-60)/15));
  for(const [input,expected] of [
   [[{attendanceId:"v",serviceIds:[p],plumbingMinutes:n}],plumber],
   [[{attendanceId:"v",serviceIds:[h,h2],handymanMinutes:n}],handyman],
   [[{attendanceId:"v",serviceIds:[h,p,h2],plumbingMinutes:n,handymanMinutes:n}],plumber+2200*Math.ceil(n/15)],
   [[{attendanceId:"v",serviceIds:[h],handymanMinutes:n},{attendanceId:"w",serviceIds:[p],plumbingMinutes:n}],plumber+handyman],
  ] as const){
   const result=price(input);
   assert.equal(result.totalIncGstCents,expected,JSON.stringify({n,input}));
   assert.equal(result.subtotalExGstCents+result.gstCents,expected);
   assert.equal(result.lines.reduce((s,l)=>s+l.amountIncGstCents,0),expected);
  }
 }
});
test("1200 varied non-stock/stock amounts never double mark up; reviewed request rejects changes, invalid quantities, duplicate identity",()=>{
 for(let n=1;n<=1200;n++){
  const result=price([{attendanceId:"v",serviceIds:[h],handymanMinutes:60,stockMaterialPriceExGstCents:n,nonStockMaterialCostExGstCents:n}]);
  assert.equal(result.lines.find(x=>x.label.startsWith("Stock materials"))?.amountExGstCents,n);
  assert.equal(result.lines.find(x=>x.label.startsWith("Non-stock"))?.amountExGstCents,n+Math.round(n*.3));
 }
 const payload={...base,attendances:[{attendanceId:"v",serviceIds:[h],handymanMinutes:15}]};
 const {reviewHash}=reviewLibraryPrice(identity,payload,initialServiceVersions);
 for(const bad of [-1,0,0.5,1441,Infinity,NaN,null,"60"]){
  assert.throws(()=>reviewLibraryPrice(identity,{...payload,attendances:[{...payload.attendances[0],handymanMinutes:bad}]},initialServiceVersions));
 }
 assert.throws(()=>reviewLibraryPrice(identity,{...payload,attendances:[payload.attendances[0],{...payload.attendances[0],attendanceId:"v "}]},initialServiceVersions));
 assert.throws(()=>requireReviewedLibraryPrice(identity,{...payload,attendances:[{...payload.attendances[0],handymanMinutes:16}]},initialServiceVersions,reviewHash));
 assert.throws(()=>requireReviewedLibraryPrice({...identity,jobId:"c".repeat(32)},payload,initialServiceVersions,reviewHash));
});
test("32 parallel report saves and 32 stale retries: one winner per revision; another company and attendance untouched",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["063_schema_migration_ledger.sql"]});
 try{
  await db.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated ledger fixture only')",["074_n2_authority_registry.sql","74f8ad65214d1b7cfc5a4437b0909ad253e201c4ba6ef6d1b46774fcbb65780a"]);
  await runQueryTransaction(db.query,async q=>{await q("SET LOCAL oro.report_field_draft_apply_approved='1'");await q(readFileSync(new URL("../db/migrations/076_job_report_field_drafts.sql",import.meta.url),"utf8"));});
  await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  const emoro={orgId:"oro" as const,business:"emoro" as const,jobId:"a".repeat(32),address:"TEST only",agencyCompanyName:"TEST"};
  const emporo={...emoro,business:"emporo" as const,jobId:"b".repeat(32)};
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at,address) VALUES($1,'emoro','TEST','Quoting','has_contact','2026-12-01T00:00:00Z','TEST only'),($2,'emporo','TEST','Quoting','has_contact','2026-12-01T00:00:00Z','TEST only')",[emoro.jobId,emporo.jobId]);
  const date="2027-01-02",date2="2027-01-03",actor="fixture@example.test";
  const d=emptyFieldDraft(emoro,date);
  await saveFieldDraft(db.query,emporo,date,0,emptyFieldDraft(emporo,date),actor);
  await saveFieldDraft(db.query,emoro,date2,0,emptyFieldDraft(emoro,date2),actor);
  const run=async(rev:number)=>Promise.all(Array.from({length:32},(_,i)=>saveFieldDraft(db.query,emoro,date,rev,{...d,findingsSummary:"candidate-"+rev+"-"+i},actor)));
  for(let rev=0;rev<8;rev++){
    const results=await run(rev);
    assert.equal(results.filter(Boolean).length,1);
    const winner=results.find(Boolean)!;
    const read=await readFieldDraft(db.query,emoro,date);
    assert.equal(read?.revision,rev+1);
    assert.equal(read?.draft.findingsSummary,winner.draft.findingsSummary);
    assert.equal((await run(rev)).filter(Boolean).length,0);
  }
  assert.equal((await readFieldDraft(db.query,emporo,date))?.revision,1);
  assert.equal((await readFieldDraft(db.query,emoro,date2))?.revision,1);
  assert.equal((await listFieldDrafts(db.query,emoro)).length,2);
 }finally{await db.close();}
});
test("64 concurrent delayed legacy observations cannot undo a confirmed paid invoice or touch another invoice",async()=>{
 const db=await openIsolatedPg();
 try{
  for(const [id,business,num] of [["inv-1","emoro","EMB_INV_0001"],["inv-2","emporo","EMP_INV_0001"]]){
   await upsertInvoice(db.query,{notionId:id,business:business as any,invoiceNumber:num,jobId:"",propertyId:"",customerId:"",status:"Sent (Final Tax Invoice)",invoiceType:"Final",issueDate:"2026-11-01",paidDate:"",dueDate:"",reminderSend:false,pmEmail:"",amountExGst:"100",createdAt:"",documents:[]});
  }
  const common={query:db.query,notionId:"inv-1",business:"emoro" as const,mode:"status_only" as const};
  const paid=await writeInvoiceWithLifecycle({...common,status:"Paid (Final)",paidDate:"2027-01-02",source:"manual_paid",eventAt:"2027-01-02T00:00:00Z"});
  assert.equal(paid.action,"apply");
  const stale=await Promise.all(Array.from({length:64},(_,n)=>writeInvoiceWithLifecycle({...common,status:"Sent (Final Tax Invoice)",paidDate:null,source:"notion_sync",eventAt:new Date(Date.UTC(2027,0,2,1,0,n)).toISOString()})));
  assert.ok(stale.every(x=>x.action==="keep"));
  const rows=await db.query<any>("SELECT notion_id,business,status,payment_status,paid_date,amount_ex_gst FROM platform.invoices ORDER BY notion_id");
  assert.equal(rows[0].payment_status,"paid");assert.equal(rows[0].paid_date,"2027-01-02");
  assert.equal(rows[1].payment_status,"unpaid");assert.equal(rows[1].business,"emporo");
 }finally{await db.close();}
});
