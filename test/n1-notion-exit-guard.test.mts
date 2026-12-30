import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {attachQueryTransaction,runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {resolveN1Owner,strictPageId,N1OwnershipHold} from "@/lib/platform/cutover/n1-ownership";
import {guardN1Copy} from "@/lib/platform/sync/n1-copy-guard";
import {runCopySync,writeN1Documents} from "@/lib/platform/sync/copy";
import {notionExitGuardOn,independentCalendarOn} from "@/lib/platform/cutover/flags";
import {testBranchId} from "@/lib/platform/automations/types";
import {writeOwnedVisitPatch,writeOwnedVisitCreate} from "@/lib/platform/cutover/owned-visit";
import {reconcileRealCalendars} from "@/lib/platform/calendar/reconcile";
import {patchJob,loadJob} from "@/lib/jobs-app/job-record";
import type {Query} from "@/lib/jobs/queries";
const id="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",id2="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",quote="cccccccccccccccccccccccccccccccc",alias="dddddddddddddddddddddddddddddddd";
const before="2026-12-01T00:00:00.000Z",after="2026-12-10T00:00:00.000Z",now=new Date("2026-12-29T00:00:00Z");
const env={PLATFORM_NOTION_EXIT_GUARD_ENABLED:"1",PLATFORM_NEON_PRIMARY:"1",NOTION_TOKEN:"fake"};
const source={kind:"job" as const,business:"emoro" as const,id:"e2a99c4d-87e9-4f3d-a99f-35d777781c32"};
const emoroParent="e2a99c4d-87e9-4f3d-a99f-35d777781c32",emporoParent="e9b91037-f9ca-8388-abb9-87e3f743cb6d";
async function fixture(){
 const d=await openIsolatedPg({migrations:["013_platform_job_edits.sql","007_platform_schedule_fields.sql","032_first_booking_sms.sql","035_leave_photo_links.sql","047_document_amount_cache.sql"]});
 await d.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS status_raw text, ADD COLUMN IF NOT EXISTS scheduled_end text, ADD COLUMN IF NOT EXISTS google_calendar_event_id text;
 ALTER TABLE platform.quotes ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false;
 ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false;
 ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false;
 CREATE TABLE IF NOT EXISTS platform.sync_state(id text PRIMARY KEY,watermark timestamptz NOT NULL,source_index int NOT NULL,start_cursor text NOT NULL DEFAULT '',cycle_start timestamptz NOT NULL)`);
 return d;
}
const page=(jobId=id,created_time=before,status="In Progress")=>({id:jobId,created_time,parent:{data_source_id:source.id},properties:{Job:{title:[{plain_text:"Synthetic fixture"}]},Status:{select:{name:status}}}});
const fake=(pages:unknown[],has_more=false,next_cursor:string|null=null)=>(async()=>Response.json({results:pages,has_more,next_cursor})) as typeof fetch;
async function seed(d:{query:Query},jobId:string,b="emoro",created=before,native:string|null=null){
 await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at,native_source) VALUES($1,$2,'Synthetic fixture','Quoting','contact_pending',$3,$4)",[jobId,b,created,native])
}
const run=(d:Awaited<ReturnType<typeof fixture>>,pages:unknown[],src=source)=>runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl:fake(pages),sources:[src]});
test("N1 switches default OFF and Neon-only doesn't call Notion or write copy state",async()=>{
 assert.equal(notionExitGuardOn({}),false);assert.equal(independentCalendarOn({PLATFORM_CALENDAR_RECONCILE_INDEPENDENT:"true"}),false);
 let called=0;let q:Query=async()=>{called++;throw Error("not allowed")};
 const r=await runCopySync({query:q,branch:testBranchId,token:"",hour:10,dryRun:false,env:{PLATFORM_NEON_ONLY:"1"},fetchImpl:async()=>{called++;throw Error("not allowed")}});
 assert.equal(r.status,200);assert.equal(r.body.ok&&r.body.skipped,true);assert.equal(called,0);
});
test("N1 real PG protects two brands on exact and normalized id, cursor stays unchanged",async()=>{
 const d=await fixture();try{await seed(d,id,"emporo");let r=await run(d,[page()]);
 assert.equal(r.status,409);assert.match(r.body.ok?"":r.body.message,/cross_business_copy/);
 const rows=await d.query<{business:string;status:string}>("SELECT business,status FROM platform.jobs");
 assert.deepEqual(rows,[{business:"emporo",status:"Quoting"}]);assert.equal((await d.query("SELECT * FROM platform.sync_state")).length,0);
 r=await run(d,[page("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")]);assert.equal(r.status,409);assert.equal((await d.query("SELECT * FROM platform.jobs")).length,1);
 }finally{await d.close()}
});
test("N1 legitimate legacy job update succeeds atomically, modern row preserved and unknown/missing modern hold",async()=>{
 const d=await fixture();try{await seed(d,id);await seed(d,id2,"emoro",after);
 const a=await run(d,[page()]);assert.equal(a.status,200);
 assert.equal((await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[id]))[0]?.status,"In Progress");
 const b=await run(d,[page(id2,after,"Complete")]);assert.equal(b.status,200);
 assert.equal((await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[id2]))[0]?.status,"Quoting");
 const state=await d.query("SELECT * FROM platform.sync_state");
 const c=await run(d,[page(quote,after)]);assert.equal(c.status,409);assert.match(c.body.ok?"":c.body.message,/missing_neon_owned_job/);
 assert.deepEqual(await d.query("SELECT * FROM platform.sync_state"),state);
 const z=await run(d,[page(quote,"")]);assert.equal(z.status,409);
 }finally{await d.close()}
});
test("N1 real PG guards child entity and parent ownership before document/row writes",async()=>{
 const d=await fixture();try{await seed(d,id,"emporo");
 await assert.rejects(runQueryTransaction(d.query,q=>guardN1Copy({query:q,kind:"quote",business:"emoro",id:quote,jobId:id,env})),/cross_business_copy/);
 await assert.rejects(runQueryTransaction(d.query,q=>guardN1Copy({query:q,kind:"invoice",business:"emoro",id:quote,jobId:id2,env})),/unknown_parent_job/);
 await seed(d,id2,"emoro");
 await d.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id) VALUES($1,'emporo','EMP_Q_TEST',$2)",[quote,id]);
 await assert.rejects(runQueryTransaction(d.query,q=>guardN1Copy({query:q,kind:"quote",business:"emoro",id:quote,jobId:id2,env})),/cross_business_copy/);
 assert.equal((await d.query<{business:string}>("SELECT business FROM platform.quotes"))[0]?.business,"emporo");
 }finally{await d.close()}
});
test("N1 native mapping prefers native authoritative row but refuses wrong brand",async()=>{
 const d=await fixture();try{await seed(d,id,"emoro",after,"native");await seed(d,alias,"emoro",before);
 await d.query("INSERT INTO platform.job_edits(id,job_id,business,actor,action,reason,before_text,after_text) VALUES('mapping',$1,'','system','notion-page-id','',$2,'')",[id,alias]);
 const o=await resolveN1Owner({jobId:alias,business:"emoro",env,query:d.query});assert.deepEqual({source:o.source,id:o.id,b:o.business},{source:"neon",id,b:"emoro"});
 await assert.rejects(resolveN1Owner({jobId:alias,business:"emporo",env,query:d.query}),/cross_business_job/);
 const result=await run(d,[page(alias,before,"Complete")]);assert.equal(result.status,200);assert.equal((await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[alias]))[0]?.status,"Quoting");
 }finally{await d.close()}
});
test("N1 ownership holds database errors, missing modern job, conflicting legacy Notion parent",async()=>{
 const d=await fixture();try{await seed(d,id);
 const notion=(jobId:string,b:string,created_time:string)=>(async()=>Response.json({id:jobId,created_time,parent:{data_source_id:b}})) as typeof fetch;
 await assert.rejects(resolveN1Owner({jobId:id,business:"emoro",query:d.query,env,fetchImpl:notion(id,emporoParent,before)}),/cross_business_job/);
 const o=await resolveN1Owner({jobId:id,business:"emoro",query:d.query,env,fetchImpl:notion(id,emoroParent,before)});assert.equal(o.source,"notion");
 await assert.rejects(resolveN1Owner({jobId:id2,query:d.query,env,fetchImpl:notion(id2,emoroParent,after)}),/neon_job_unavailable/);
 let requests=0;const bad:Query=async()=>{throw Error("DB offline")};await assert.rejects(resolveN1Owner({jobId:id,query:bad,env,fetchImpl:async()=>{requests++;throw Error()}}),/DB offline/);assert.equal(requests,0);
 }finally{await d.close()}
});
test("N1 guarded job write cannot fall back to Notion when owned SQL fails; wrong-brand read holds",async()=>{
 const d=await fixture();const prev={...process.env};
 try{Object.assign(process.env,env);await seed(d,id,"emoro",after);let external=0;
 const query:Query=attachQueryTransaction(async(text,params=[])=>d.query(text,params),async fn=>runQueryTransaction(d.query,async tx=>{
  const wrapped:Query=attachQueryTransaction(async(text,params=[])=>text.includes("UPDATE platform.jobs")?Promise.reject(Error("write failed")):tx(text,params),async inner=>inner(wrapped));
  return fn(wrapped)
 }));
 const result=await patchJob(id,{Status:{select:{name:"Complete"}}},async()=>{external++;throw Error("external not allowed")},query);assert.equal(result,false);assert.equal(external,0);
 const wrong=await loadJob("emporo",id,async()=>{external++;throw Error("external not allowed")},d.query);assert.equal(wrong.ok,false);assert.equal(external,0);
 }finally{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev);await d.close()}
});
test("N1 strict document replacement rejects changed or omitted pointer and rolls the entire page back",async()=>{
 const d=await fixture();try{const doc={id:quote+":quote_doc",label:"quote_doc",externalId:"synthetic-doc",url:""};
 await writeN1Documents(d.query,"emoro","quote",quote,[doc]);
 await assert.rejects(runQueryTransaction(d.query,async q=>{await seed({query:q},id);await writeN1Documents(q,"emoro","quote",quote,[{...doc,externalId:"incorrect-new-doc"}])}),/document_pointer_change_review/);
 assert.equal((await d.query("SELECT * FROM platform.jobs")).length,0);
 await assert.rejects(writeN1Documents(d.query,"emoro","quote",quote,[]),/document_pointer_change_review/);
 const old=await d.query<{external_id:string}>("SELECT external_id FROM platform.documents");assert.deepEqual(old,[{external_id:"synthetic-doc"}]);
 await writeN1Documents(d.query,"emoro","quote",quote,[doc,{id:quote+":quote_pdf",label:"quote_pdf",externalId:"synthetic-pdf",url:""}]);assert.equal((await d.query("SELECT * FROM platform.documents")).length,2);
 await assert.rejects(writeN1Documents(d.query,"emporo","quote",quote,[doc]),/document_identity_conflict/);
 }finally{await d.close()}
});
test("N1 incomplete Notion pagination does not advance watermark; malformed IDs hold",async()=>{
 const d=await fixture();try{const res=await runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl:fake([page()],true,null),sources:[source]});assert.equal(res.status,409);assert.equal((await d.query("SELECT * FROM platform.sync_state")).length,0);assert.equal((await d.query("SELECT * FROM platform.jobs")).length,0);
 assert.throws(()=>strictPageId("prefix-"+id),N1OwnershipHold);
 }finally{await d.close()}
});
test("N1 independent Calendar route requires all 3 flags, cron auth and correct work branch; no schedule change",()=>{
 const route=readFileSync(new URL("../src/app/api/platform/calendar-reconcile/route.ts",import.meta.url),"utf8");
 assert.match(route,/neonOnlyOn\(\).*notionExitGuardOn\(\).*independentCalendarOn\(\)/);assert.match(route,/testBranchId/);assert.match(route,/authorization/);
 const sync=readFileSync(new URL("../src/app/api/platform/sync/route.ts",import.meta.url),"utf8");assert.match(sync,/neonOnly&&notionExitGuardOn\(\)&&independentCalendarOn\(\)/);
 const v=readFileSync(new URL("../vercel.json",import.meta.url),"utf8");assert.doesNotMatch(v,/calendar-reconcile/);
});

test("N1 real guarded authoritative patch and visit transaction succeed, wrong visit or company hold",async()=>{
 const d=await fixture();const prev={...process.env};try{Object.assign(process.env,env,{PLATFORM_NEON_ONLY:"1"});await seed(d,id,"emoro",after);await seed(d,id2,"emporo",after);
 let external=0;const no=async()=>{external++;throw Error("external forbidden")};
 const ok=await patchJob(id,{Status:{select:{name:"In Progress"}}, "Last Contact Attempt At":{date:{start:"2026-12-29T00:30:00Z"}}},no,d.query);assert.equal(ok,true);
 assert.equal((await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[id]))[0]?.status,"In Progress");
 const wrong=await writeOwnedVisitCreate({business:"emporo",jobId:id,properties:{"Visit #":{number:1}},query:d.query,notionCreate:no});assert.equal(wrong,null);
 const visit=await writeOwnedVisitCreate({business:"emoro",jobId:id,properties:{"Visit #":{number:1}},query:d.query,notionCreate:no});assert.ok(visit);
 const duplicate=await writeOwnedVisitCreate({business:"emoro",jobId:id,properties:{"Visit #":{number:1}},query:d.query,notionCreate:no});assert.equal(duplicate,null);
 assert.equal((await d.query("SELECT * FROM platform.job_visits")).length,1);
 const mismatched=await writeOwnedVisitPatch({jobId:id2,visitId:visit!,properties:{Outcome:{select:{name:"Job complete"}}},query:d.query,notionPatch:no});assert.equal(mismatched,false);
 assert.equal((await d.query("SELECT * FROM platform.leaves")).length,0);
 const match=await writeOwnedVisitPatch({jobId:id,visitId:visit!,properties:{Outcome:{select:{name:"Job complete"}}},query:d.query,notionPatch:no});assert.equal(match,true);
 assert.equal((await d.query("SELECT * FROM platform.leaves")).length,1);
 assert.equal(external,0);
 }finally{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev);await d.close()}
});
test("N1 concurrent page snapshot cannot regress a completed cursor; exactly one commit",async()=>{
 const d=await fixture();try{
 let count=0;let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const fetchImpl=(async()=>{count++;if(count===2)release();await gate;return Response.json({results:[page()],has_more:false,next_cursor:null})}) as typeof fetch;
 await seed(d,id);const make=()=>runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl,sources:[source]});
 const out=await Promise.all([make(),make()]);assert.deepEqual(out.map(r=>r.status).sort(),[200,409]);
 assert.equal((await d.query("SELECT * FROM platform.sync_state")).length,1);
 }finally{await d.close()}
});
test("N1 Calendar strict independent failure is surfaced, not an empty green result",async()=>{
 let external=0;const query:Query=async()=>{throw Error("DB unavailable")};
 await assert.rejects(reconcileRealCalendars({branch:testBranchId,query,dryRun:true,env:{...env,PLATFORM_NEON_ONLY:"1",NODE_ENV:"test"},fetchImpl:async()=>{external++;throw Error()}}),/DB unavailable/);
 assert.equal(external,0);
});

test("N1 guarded ownership rejects legal entity relation mismatch before a business action",async()=>{
 const d=await fixture();try{await seed(d,id,"emoro",after);
 await d.query("INSERT INTO platform.properties(notion_id,business,address) VALUES($1,'emporo','Synthetic')",[quote]);
 await d.query("UPDATE platform.jobs SET property_id=$2 WHERE notion_id=$1",[id,quote]);
 await assert.rejects(resolveN1Owner({jobId:id,query:d.query,env}),/owned_job_relations_unverified/);
 }finally{await d.close()}
});
test("N1 strict copy refuses a malformed page id and wrong provider parent before writing",async()=>{
 const d=await fixture();try{
 const wrong=[{...page(id),parent:{data_source_id:emporoParent}}];const a=await run(d,wrong);assert.equal(a.status,409);
 const q=await run(d,[page(id+"suffix")]);assert.equal(q.status,409);
 assert.equal((await d.query("SELECT * FROM platform.jobs")).length,0);assert.equal((await d.query("SELECT * FROM platform.sync_state")).length,0);
 }finally{await d.close()}
});
test("N1 strict quote intake rejects branded number mismatch and ambiguous job relation",async()=>{
 const d=await fixture();try{await seed(d,id);await seed(d,id2);
 const src={kind:"quote" as const,business:"emoro" as const,id:"6fec0891-4ac2-4d53-a13b-4f3e67d52eee"};
 const make=(number:string,ids:string[])=>({id:quote,created_time:before,parent:{data_source_id:src.id},properties:{"Quote ID":{title:[{plain_text:number}]},Job:{relation:ids.map(id=>({id}))},Status:{select:{name:"Draft"}}}});
 const result=await runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl:fake([make("EMP_Q_0999",[id])]),sources:[src]});assert.equal(result.status,409);assert.match(result.body.ok?"":result.body.message,/number_brand_mismatch/);
 const other=await runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl:fake([make("EMB_Q_0999",[id,id2])]),sources:[src]});assert.equal(other.status,409);assert.match(other.body.ok?"":other.body.message,/parent_relation_ambiguous/);
 assert.equal((await d.query("SELECT * FROM platform.quotes")).length,0);
 }finally{await d.close()}
});
test("N1 quote page writes parent and pointer then atomically holds a changed pointer/status/cursor",async()=>{
 const d=await fixture();try{await seed(d,id);const src={kind:"quote" as const,business:"emoro" as const,id:"6fec0891-4ac2-4d53-a13b-4f3e67d52eee"};
 const make=(status:string,doc:string)=>({id:quote,created_time:before,parent:{data_source_id:src.id},properties:{"Quote ID":{title:[{plain_text:"EMB_Q_0999"}]},Job:{relation:[{id}]},Status:{select:{name:status}},"Google Doc ID":{rich_text:[{plain_text:doc}]}}});
 const call=(p:unknown)=>runCopySync({query:d.query,branch:testBranchId,token:"fake",hour:10,now,dryRun:false,env,fetchImpl:fake([p]),sources:[src]});
 const a=await call(make("Draft","synthetic-doc"));assert.equal(a.status,200);
 const rows=await d.query<{status:string;job_id:string}>("SELECT status,job_id FROM platform.quotes");
 assert.deepEqual(rows,[{status:"Draft",job_id:id}]);const pointers=await d.query("SELECT external_id FROM platform.documents");assert.deepEqual(pointers,[{external_id:"synthetic-doc"}]);
 const cursor=await d.query("SELECT * FROM platform.sync_state");
 const z=await call(make("Approved","different-doc"));assert.equal(z.status,409);assert.match(z.body.ok?"":z.body.message,/document_pointer_change_review/);
 assert.deepEqual(await d.query("SELECT status,job_id FROM platform.quotes"),rows);
 assert.deepEqual(await d.query("SELECT external_id FROM platform.documents"),pointers);
 assert.deepEqual(await d.query("SELECT * FROM platform.sync_state"),cursor);
 await d.query("UPDATE platform.quotes SET quoted_amount_ex_gst=123 WHERE notion_id=$1",[quote]);
 assert.equal((await call(make("Draft","synthetic-doc"))).status,200);
 assert.equal(String((await d.query<{quoted_amount_ex_gst:string}>("SELECT quoted_amount_ex_gst FROM platform.quotes"))[0]?.quoted_amount_ex_gst),"123.00");
 const conflict=make("Draft","synthetic-doc");Object.assign(conflict.properties,{"Quoted Amount":{number:321}});
 const held=await call(conflict);assert.equal(held.status,409);assert.match(held.body.ok?"":held.body.message,/quote_amount_conflict/);
 }finally{await d.close()}
});


test("N1 A12 storage remains closed if the ownership guard is disabled even with Neon-only enabled",async()=>{
 const {openA12Query}=await import("@/lib/platform/workbench/a12/runtime");
 await assert.rejects(openA12Query({PLATFORM_WORKBENCH_PERSISTENCE_ENABLED:"1",PLATFORM_NEON_ONLY:"1",PLATFORM_NOTION_EXIT_GUARD_ENABLED:"0"}),/Link storage unavailable/);
});
