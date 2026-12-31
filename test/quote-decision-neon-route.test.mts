import assert from "node:assert/strict";
import test from "node:test";
import type {Query} from "@/lib/jobs/queries";

// Test actual decision orchestration, with all provider / data access seams synthetic.
// The separate PG suite verifies the actual SQL, including stale rows and failures.
test("Neon staff quote filing reports partial failures and retries only the exact quote at the quoting stage", async t=>{
 const jobId="10000000-0000-4000-8000-000000000001",pageId="20000000-0000-4000-8000-000000000001";
 const pdf="SYNTHETIC_MAIN_PDF",source="SYNTHETIC_DOC";
 let status="Quote Pending Approve",jobStatus="Quoting",parent="SYNTHETIC_RECENT",rejectSave=false,rejectJob=false;
 let providerWrites=0,jobWrites=0,queryWrites=0;
 const query:Query=async (sql,params=[])=>{
  if(sql.startsWith("SELECT notion_id,business,job_id"))return [{notion_id:pageId,business:"emoro",job_id:jobId,status,inactive:false}] as never[];
  if(sql.startsWith("SELECT business,external_id"))return [{business:"emoro",external_id:pdf}] as never[];
  if(sql.startsWith("UPDATE platform.quotes q SET status=")){
   assert.equal(params[1],pageId);assert.equal(params[2],"emoro");assert.equal(params[3],jobId);assert.equal(params[6],pdf);
   if(rejectSave)throw Error("synthetic write failure");
   if(status!==params[4])return [];status=String(params[0]);queryWrites++;return [{notion_id:pageId}] as never[];
  }
  throw Error("unexpected SQL "+sql);
 };
 const url=(path:string)=>new URL("../src/lib/platform/"+path,import.meta.url).href;
 t.mock.module(url("cutover/n2-financial-view.ts"),{namedExports:{assertN2LegacyFinancialJobWrite:async()=>{},assertN2LegacyFinancialChildWrite:async()=>{}}});
 t.mock.module(url("cutover/owned-check.ts"),{namedExports:{neonOwnsJobId:async()=>true}});
 t.mock.module(url("billing/quote-store.ts"),{namedExports:{openBillingQuery:async()=>({query})}});
 t.mock.module(url("cutover/neon-jobs.ts"),{namedExports:{loadNeonJob:async()=>({title:"Test_quote",address:"Test address",contacts:[],status:jobStatus})}});
 t.mock.module(url("cutover/outbox.ts"),{namedExports:{enqueueNotionBackup:async()=>{}}});
 t.mock.module(url("cutover/owned.ts"),{namedExports:{writeOwnedJobPatch:async(input:{expectedStatus?:string})=>{assert.equal(input.expectedStatus,"Quoting");if(rejectJob)return false;jobStatus="Quote (Approved)";jobWrites++;return true}}});
 const {runQuoteDecision,quoteDecisionFolder}=await import("@/lib/platform/drive/quote-decision");
 const dest=quoteDecisionFolder("emoro","approve");
 const fetchImpl=async (input:RequestInfo|URL,init?:RequestInit)=>{
  const u=new URL(String(input));assert.equal(u.hostname,"www.googleapis.com");assert.ok(u.pathname.endsWith(pdf));assert.ok(!u.pathname.endsWith(source));
  if(init?.method==="PATCH"){providerWrites++;parent=dest;return Response.json({id:pdf,parents:[dest]})}
  return Response.json({id:pdf,name:"Synthetic.pdf",mimeType:"application/pdf",parents:[parent],trashed:false});
 };
 const approve=()=>runQuoteDecision({decision:"approve",business:"emoro",jobId,pageId,fetchImpl,driveToken:"synthetic-token",notionToken:""});
 // Moving is not enough: a failed quote database operation is a partial failure.
 rejectSave=true;
 const failed=await approve();assert.equal(failed.ok,false);assert.equal(failed.changed,true);assert.equal(queryWrites,0);assert.equal(jobWrites,0);assert.equal(providerWrites,1);
 rejectSave=false;rejectJob=true;
 const partial=await approve();assert.equal(partial.ok,false);assert.equal(partial.changed,true);assert.equal(status,"Quote Approved_Webhook");assert.equal(jobStatus,"Quoting");assert.equal(providerWrites,1);
 // Repeated confirmation can complete the failed job write while the PDF is already filed.
 rejectJob=false;
 const recovered=await approve();assert.equal(recovered.ok,true);assert.equal(jobStatus,"Quote (Approved)");assert.equal(providerWrites,1);assert.equal(jobWrites,1);
 const again=await approve();assert.equal(again.ok,true);assert.equal(again.changed,false);assert.equal(providerWrites,1);assert.equal(jobWrites,1);
 jobStatus="Complete";status="Quote Pending Approve";
 const advanced=await approve();assert.equal(advanced.ok,false);assert.equal(advanced.changed,false);assert.equal(providerWrites,1);assert.equal(jobWrites,1);
});
