import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import {randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction,attachPgPoolTransaction} from "@/lib/platform/invoices/query-transaction";
import type {Query} from "@/lib/jobs/queries";
import {workflowFenceInstalled} from "@/lib/platform/workflow/legacy-fence";
import {visibleA12Snapshot} from "@/lib/platform/workbench/workflow-overlay";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {assertMigrationChecksumIntegrity,PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_073} from "@/lib/platform/gmail-production/production-safe-entry";
import {a12Enabled,a12SchemaStatus,A12_MIGRATION} from "@/lib/platform/workbench/a12/schema";
import {createA12CalendarClient,mergeCalendarBatch,type A12CalendarClient} from "@/lib/platform/workbench/a12/calendar";
import {createA12GmailClient,routeGmailMessage,evidenceFromGmail,extractDeadlineHint,type A12GmailClient,type A12GmailMessage} from "@/lib/platform/workbench/a12/gmail";
import {diffCalendarEvents} from "@/lib/platform/workbench/connectors/calendar-adapter";
import {runA12Sync,a12Snapshot} from "@/lib/platform/workbench/a12/sync";
import {loadA12State,commitA12State,reviewA12Item,A12Conflict} from "@/lib/platform/workbench/a12/store";
import {compareParity,retirementReview,recordParity,workbenchParityRows,type ParityObservation} from "@/lib/platform/workbench/a12/parity";
import type {JobCoreRecord,WorkbenchEvidenceEvent} from "@/lib/platform/workbench/types";
import type {PlatformReadResult,KnownCalendarVisit} from "@/lib/platform/workbench/connectors/types";
import {matchEvidenceToJobs} from "@/lib/platform/workbench/reconcile";
import {openA12Query} from "@/lib/platform/workbench/a12/runtime";
const now="2026-12-29T04:00:00.000Z",later="2026-12-29T04:10:00.000Z",tomorrow="2026-12-29T22:00:00.000Z";
const job1:JobCoreRecord={jobId:"synthetic-emoro",business:"emoro",address:"1 Synthetic St",status:"In Progress",tenantName:"Synthetic",tenantPhone:"",calendarEventId:"same-event",scheduled:tomorrow,bookingConfirmed:true,updatedAt:now,manualStatusConfirmed:true,emailThreadId:"thread-emoro",workOrderNumber:"EMB-1000"};
const job2:JobCoreRecord={...job1,jobId:"synthetic-emporo",business:"emporo",address:"2 Synthetic Rd",emailThreadId:"thread-emporo",workOrderNumber:"EMP-2000"};
const active:JobCoreRecord={...job1,jobId:"synthetic-new",status:"New Work Order",calendarEventId:undefined,scheduled:undefined,bookingConfirmed:false,emailThreadId:"thread-new",workOrderNumber:"EMB-1001",address:"3 Synthetic Ave"};
const known=(jobs:JobCoreRecord[])=>jobs.flatMap(j=>j.calendarEventId?[{business:j.business,eventId:j.calendarEventId,jobId:j.jobId,start:j.scheduled,address:j.address}]:[]);
function platform(jobs=[job1,job2,active]):PlatformReadResult{return {mode:"live",jobs,activity:[],knownCalendar:known(jobs),workbenchTablesReady:true,error:"",dataStale:false,writesDatabase:false}}
const mail=(patch:Partial<A12GmailMessage>={}):A12GmailMessage=>({id:"msg1",threadId:"thread-emoro",internalDate:now,headers:{from:"pm@example.invalid",to:"info.emoro@orosvc.com",subject:"Work order EMB-1000 — quotation due tomorrow"},snippet:"Please review the quotation; due tomorrow.",labels:["INBOX"],...patch});
const cal=(business:"emoro"|"emporo",status="confirmed")=>({id:"same-event",business,status,summary:"Synthetic visit",location:business==="emoro"?job1.address:job2.address,start:tomorrow});
const migrationList=["056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql","064_invoice_lifecycle_backfill_audit.sql","066_invoice_lifecycle_atomic_write.sql","065_invoice_lifecycle_backfill.sql","067_a9b2_gmail_anti_duplication.sql","068_phase9b2_stage1_production_gmail.sql","069_phase9b2_stage2cd_session_recovery.sql","070_phase9b2_stage2cd_production_admission.sql","071_a11_link_persistence.sql"];
const pdfMigration="072_a11b_formal_quote_pdf.sql";
async function db(){
 const d=await openIsolatedPg({migrations:migrationList});
 function sql(name:string){return readFileSync(new URL("../db/migrations/"+name,import.meta.url),"utf8")}
 async function register(q:typeof d.query,n:string){await q("SELECT platform.register_schema_migration($1,$2,$3,$4)",[n,computeMigrationChecksum(sql(n)),"a12-test","synthetic"])}
 for(const n of migrationList)await register(d.query,n);
 for(const n of [pdfMigration,A12_MIGRATION])await runQueryTransaction(d.query,async q=>{await q(sql(n));await register(q,n)});
 return d;
}
test("A12 Calendar omission, tomorrow window and same event ID across brands never imply cancellation",()=>{
 const k=known([job1,job2]);const diff=diffCalendarEvents([cal("emporo")],k);
 assert.equal(diff.cancelled.length,0);assert.equal(diff.unverified?.[0]?.business,"emoro");
 const first=mergeCalendarBatch([],{events:[cal("emoro")],nextToken:"c1",full:true,expired:false},"emoro",k,now);
 assert.equal(first.records[0]?.state,"confirmed");
 const empty=mergeCalendarBatch(first.records,{events:[],nextToken:"c2",full:false,expired:false},"emoro",k,later);assert.equal(empty.records[0]?.state,"confirmed");assert.equal(empty.evidence.length,0);
 const missing=mergeCalendarBatch(first.records,{events:[],nextToken:"c3",full:true,expired:true},"emoro",k,later);assert.equal(missing.records[0]?.state,"unverified");assert.equal(missing.evidence.length,0);
 const cancelled=mergeCalendarBatch(first.records,{events:[cal("emoro","cancelled")],nextToken:"c4",full:false,expired:false},"emoro",k,later);
 assert.equal(cancelled.evidence[0]?.calendarStatus,"cancelled");assert.equal(cancelled.evidence[0]?.boundJobId,job1.jobId);
 assert.throws(()=>mergeCalendarBatch(first.records,{events:[cal("emporo","cancelled")],nextToken:"c4",full:false,expired:false},"emoro",k,later),/brand mismatch/);
});
test("A12 brand/thread routing, Sent evidence, explicit deadline, ambiguous address never binds cross company",()=>{
 assert.equal(routeGmailMessage(mail(),[job1,job2]) instanceof Object,true);
 assert.deepEqual(routeGmailMessage(mail({headers:{from:"info.emoro@orosvc.com",to:"pm@example.invalid"},labels:["SENT"]}),[job1,job2]),{business:"emoro",boundJobId:job1.jobId,direction:"outbound"});
 assert.equal(routeGmailMessage(mail({headers:{from:"pm@example.invalid",to:"info.emoro@orosvc.com, info.emporo@orosvc.com"}}),[job1,job2]),"unrouted");
 assert.equal(routeGmailMessage(mail({threadId:"unknown",headers:{from:"spoofer@example.invalid",to:"info@orosvc.com",subject:"Emporo Emoro work order"}}),[job1,job2]),"unrouted");
 const e=evidenceFromGmail(mail(),[job1,job2]);assert.equal(typeof e,"object");if(typeof e==="object"){assert.equal(e.deadlineHint,"2026-12-30");assert.equal(e.business,"emoro");assert.equal(e.direction,"inbound")}
 assert.equal(extractDeadlineHint("due by 31/02/2026",now),"");
 const wrong=matchEvidenceToJobs({source:"gmail",externalId:"x",threadId:"",business:"emoro",address:job2.address,summary:"Synthetic",occurredAt:now},[job1,job2]);assert.notEqual(wrong.matchStatus,"matched");
});
test("A12 Google Calendar complete pages, syncToken only, 410 rebootstrap, 404 is not cancellation",async()=>{
 const env={WORKBENCH_GOOGLE_CLIENT_ID:"synthetic",WORKBENCH_GOOGLE_CLIENT_SECRET:"synthetic",WORKBENCH_CALENDAR_REFRESH_TOKEN:"synthetic"};
 let calls:URL[]=[];let expires=true;
 const fake=(async(url:URL|string)=>{
  const u=new URL(String(url));calls.push(u);
  if(u.hostname==="oauth2.googleapis.com")return Response.json({access_token:"synthetic",scope:"https://www.googleapis.com/auth/calendar.readonly"});
  if(u.searchParams.get("syncToken")==="old"&&expires){expires=false;return new Response("",{status:410})}
  if(u.searchParams.get("syncToken")==="missing")return new Response("",{status:404});
  if(!u.searchParams.get("pageToken")&&!u.searchParams.get("syncToken"))return Response.json({items:[{id:"x",status:"confirmed",start:{dateTime:tomorrow}}],nextPageToken:"next"});
  return Response.json({items:[],nextSyncToken:"new"});
 }) as typeof fetch;
 const client=createA12CalendarClient(env,fake);
 const first=await client.read("emoro","",now,tomorrow);assert.equal(first.nextToken,"new");assert.equal(first.events.length,1);assert.ok(calls.some(x=>x.searchParams.get("timeMax")===tomorrow));
 const resync=await client.read("emoro","old",now,tomorrow);assert.equal(resync.full,true);assert.equal(resync.expired,true);
 const delta=await client.read("emoro","new",now,tomorrow);assert.equal(delta.events.length,0);assert.equal(delta.full,false);
 const syncCall=calls.find(x=>x.searchParams.get("syncToken")==="new");assert.ok(syncCall);assert.equal(syncCall.searchParams.has("timeMin"),false);assert.equal(syncCall.searchParams.has("timeMax"),false);
 await assert.rejects(client.read("emoro","missing",now,tomorrow));
});
test("A12 Gmail profile, Sent + inbound metadata, last history page, 404 safe resync and least privilege",async()=>{
 const env={WORKBENCH_GOOGLE_CLIENT_ID:"synthetic",WORKBENCH_GOOGLE_CLIENT_SECRET:"synthetic",WORKBENCH_GMAIL_REFRESH_TOKEN:"synthetic"};
 const calls:URL[]=[];let scope="https://www.googleapis.com/auth/gmail.readonly";
 const fake=(async(url:URL|string)=>{
  const u=new URL(String(url));calls.push(u);
  if(u.hostname==="oauth2.googleapis.com")return Response.json({access_token:"synthetic",scope});
  if(u.pathname.endsWith("/profile"))return Response.json({emailAddress:"pat.z@orosvc.com",historyId:"100"});
  if(u.pathname.endsWith("/history")){
   if(u.searchParams.get("startHistoryId")==="1")return new Response("",{status:404});
   if(!u.searchParams.get("pageToken"))return Response.json({history:[{messagesAdded:[{message:{id:"inbound"}}]}],nextPageToken:"page2",historyId:"101"});
   return Response.json({history:[{messagesAdded:[{message:{id:"outbound"}}]}],historyId:"102"});
  }
  if(u.pathname.endsWith("/messages"))return Response.json({messages:[{id:"inbound"},{id:"outbound"}]});
  const mid=u.pathname.split("/").pop()!;return Response.json({id:mid,threadId:"thread-emoro",internalDate:String(Date.parse(now)),labelIds:[mid==="outbound"?"SENT":"INBOX"],snippet:"Synthetic",payload:{headers:[{name:"From",value:mid==="outbound"?"info.emoro@orosvc.com":"pm@example.invalid"},{name:"To",value:mid==="outbound"?"pm@example.invalid":"info.emoro@orosvc.com"},{name:"Subject",value:"Quote received"}]}});
 }) as typeof fetch;
 const client=createA12GmailClient(env,fake);const full=await client.read("",now,tomorrow);assert.equal(full.messages.length,2);assert.equal(full.historyId,"100");
 const delta=await client.read("100",now,tomorrow);assert.equal(delta.historyId,"102");assert.equal(delta.messages.length,2);
 const expired=await client.read("1",now,tomorrow);assert.equal(expired.full,true);assert.equal(expired.expired,true);
 assert.ok(calls.filter(u=>u.pathname.includes("/messages/")).every(u=>u.searchParams.get("format")==="metadata"));
 scope="https://www.googleapis.com/auth/gmail.modify";await assert.rejects(createA12GmailClient(env,fake).read("",now,tomorrow),/scope/);
});
test("A12 migration exact ledger, durable restart, empty delta retains history, explicit cancellation only one brand",async()=>{
 const d=await db();
 try{
  assert.equal(await a12SchemaStatus(d.query),"ready");assert.equal(PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_073.length,12);
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  let pass=0;
  const gmail:A12GmailClient={configured:true,async read(){return {messages:pass===0?[mail()]:[],historyId:String(100+pass),full:pass===0,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(b){if(pass===2&&b==="emoro")throw Error("pagination timeout");return {events:pass===0?[cal(b)]:pass===3&&b==="emoro"?[cal(b,"cancelled")]:[],nextToken:b+"-"+pass,full:pass===0,expired:false}}};
  const run=(at:string)=>runA12Sync({query:d.query,now:at,platformReader:async()=>platform(),gmail,calendar});
  const a=await run(now);assert.equal(a.snapshot.durable,true);assert.equal(a.snapshot.revision,1);assert.equal(a.snapshot.dataStale,false);assert.ok(a.snapshot.sync.cursors.every(c=>c.cursorToken===""));
  let s=await loadA12State(d.query,"oro",now);assert.equal(s.evidence.filter(x=>x.source==="gmail").length,1);assert.equal(s.calendar.filter(e=>e.state==="confirmed").length,2);
  pass=1;const b=await run(later);assert.equal(b.snapshot.revision,2);s=await loadA12State(d.query,"oro",later);assert.equal(s.evidence.filter(x=>x.source==="gmail").length,1);assert.equal(s.calendar.filter(e=>e.state==="confirmed").length,2);
  pass=2;const c=await run(later);assert.equal(c.snapshot.dataStale,true);s=await loadA12State(d.query,"oro",later);assert.equal(s.cursors.find(c=>c.source==="calendar"&&c.business==="emoro")?.cursorToken,"emoro-1");assert.equal(s.calendar.filter(e=>e.state==="confirmed").length,2);assert.equal(s.evidence.filter(e=>e.calendarStatus==="cancelled").length,0);
  pass=3;await run(later);s=await loadA12State(d.query,"oro",later);
  assert.equal(s.calendar.find(e=>e.business==="emoro")?.state,"cancelled");assert.equal(s.calendar.find(e=>e.business==="emporo")?.state,"confirmed");assert.equal(s.evidence.filter(e=>e.calendarStatus==="cancelled").length,1);
  assert.equal(s.jobs.find(j=>j.business==="emoro"&&j.jobId===job1.jobId)?.status,"In Progress");
  assert.equal((await loadA12State(d.query,"other",later)).jobs.length,0);
 }finally{await d.close()}
});
test("A12 CAS concurrent refresh and evidence write failure roll back cursor and version; reviewed status persists",async()=>{
 const d=await db();
 try{
  const gmail:A12GmailClient={configured:true,async read(){return {messages:[mail({headers:{from:"pm@example.invalid",to:"info.emoro@orosvc.com",subject:"Booking confirmed"},snippet:"booking confirmed"})],historyId:"100",full:true,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(){return {events:[],nextToken:"cal",full:true,expired:false}}};
  const a=await runA12Sync({query:d.query,now,platformReader:async()=>platform(),gmail,calendar});
  const state=await loadA12State(d.query,"oro",now);
  const item=state.reviews.find(r=>r.kind==="booking_conflict");assert.ok(item);
  const reviewed=await reviewA12Item(d.query,{revision:state.revision,business:item.business,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,action:"dismiss",now:later});
  assert.equal(reviewed.reviews.find(r=>r.id===item.id)?.status,"dismissed");
  const next={...reviewed,updatedAt:later};
  const outcomes=await Promise.allSettled([commitA12State(d.query,reviewed.revision,next),commitA12State(d.query,reviewed.revision,next)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1);assert.equal(outcomes.filter(x=>x.status==="rejected"&&x.reason instanceof A12Conflict).length,1);
  const latest=await loadA12State(d.query,"oro",later);
  await d.query("CREATE FUNCTION platform.test_a12_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test injected'; END $$; CREATE TRIGGER test_a12_fail BEFORE INSERT ON platform.workbench_evidence_events FOR EACH ROW EXECUTE FUNCTION platform.test_a12_fail()");
  const changed={...latest,updatedAt:later,cursors:latest.cursors.map(c=>({...c,cursorToken:"bad"})),evidence:[...latest.evidence,{source:"gmail" as const,business:"emoro" as const,externalId:"new-msg",threadId:"thread-emoro",summary:"Test only",occurredAt:later}]};
  await assert.rejects(commitA12State(d.query,latest.revision,changed),/test injected/);
  const after=await loadA12State(d.query,"oro",later);assert.equal(after.revision,latest.revision);assert.deepEqual(after.cursors,latest.cursors);
  assert.equal(after.reviews.find(r=>r.id===item.id)?.status,"dismissed");
 }finally{await d.close()}
});
test("A12 strict default OFF and partial schema fail closed",async()=>{
 assert.equal(a12Enabled({}),false);await assert.rejects(openA12Query({}));
 const d=await db();try{await d.query("ALTER TABLE platform.workbench_evidence_events DISABLE TRIGGER a12_evidence_no_delete");assert.equal(await a12SchemaStatus(d.query),"partial");assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_073_incomplete"})}finally{await d.close()}
});
test("A12 actual parity requires 14 complete days, no mismatch, real receipts and critical reachability; synthetic never counts",()=>{
 const receipts={active_jobs:["x1"],contacting_tenant:["x2"],new_work_order:["x3"],today_route:["x4"],critical_alert:["x5"]};
 const row={kind:"active_jobs" as const,business:"emoro" as const,jobId:"synthetic",status:"In Progress"};
 const base:ParityObservation={sampleDay:"2026-12-29",observedAt:now,source:"synthetic",sourceComplete:true,workbenchFresh:true,criticalReachable:true,rollbackVerified:true,receipts,slack:[row],workbench:[row]};
 const synthetic=compareParity(base);assert.equal(synthetic.pass,true);assert.equal(retirementReview([synthetic],"2026-12-29").eligible,false);
 assert.equal(compareParity({...base,workbench:[]}).pass,false);
 assert.equal(compareParity({...base,workbench:[row,row]}).duplicates.length,1);
 assert.equal(compareParity({...base,criticalReachable:false}).pass,false);
 const results=Array.from({length:14},(_,i)=>{const dt=new Date(Date.parse(now)-i*86400000);return compareParity({...base,source:"actual_slack",observedAt:dt.toISOString(),sampleDay:dt.toISOString().slice(0,10)})});
 assert.equal(retirementReview(results,"2026-12-29").eligible,true);
 assert.ok(results.every(r=>r.retirementEligible===false));
 assert.equal(retirementReview(results.slice(0,13),"2026-12-29").eligible,false);
});
test("A12 missing/truncated provider page does not return a usable cursor",async()=>{
 const env={WORKBENCH_GOOGLE_CLIENT_ID:"synthetic",WORKBENCH_GOOGLE_CLIENT_SECRET:"synthetic",WORKBENCH_GMAIL_REFRESH_TOKEN:"synthetic",WORKBENCH_CALENDAR_REFRESH_TOKEN:"synthetic"};
 let pages=0;
 const calendar=createA12CalendarClient(env,(async(url:URL|string)=>{const u=new URL(String(url));if(u.hostname==="oauth2.googleapis.com")return Response.json({access_token:"synthetic",scope:"https://www.googleapis.com/auth/calendar.readonly"});pages++;return Response.json({items:[],nextPageToken:"next-"+pages})}) as typeof fetch);
 await assert.rejects(calendar.read("emoro","",now,tomorrow),/pagination limit/);assert.equal(pages,12);
 const gmail=createA12GmailClient(env,(async(url:URL|string)=>{const u=new URL(String(url));if(u.hostname==="oauth2.googleapis.com")return Response.json({access_token:"synthetic",scope:"https://www.googleapis.com/auth/gmail.readonly"});if(u.pathname.endsWith("/profile"))return Response.json({emailAddress:"pat.z@orosvc.com",historyId:"100"});return Response.json({history:[],nextPageToken:"repeated"})}) as typeof fetch);
 await assert.rejects(gmail.read("99",now,tomorrow),/Repeated Gmail history page/);
});
test("A12 unresolved group message remains neutral across restart and manual acknowledgement is idempotent",async()=>{
 const d=await db();try{
  const group=mail({id:"neutral",threadId:"unknown",headers:{from:"pm@example.invalid",to:"info@orosvc.com",subject:"New work order"},snippet:"Synthetic"});
  const gm:A12GmailClient={configured:true,async read(){return {messages:[group],historyId:"100",full:true,expired:false}}};
  const ca:A12CalendarClient={configured:true,async read(b){return {events:[cal(b)],nextToken:"x",full:true,expired:false}}};
  const sync=()=>runA12Sync({query:d.query,now,platformReader:async()=>platform(),gmail:gm,calendar:ca});
  const a=await sync();assert.equal(a.snapshot.unrouted,1);assert.equal(a.snapshot.dataStale,true);
  const s=await loadA12State(d.query,"oro",now);assert.equal(s.evidence.filter(e=>e.source==="gmail").length,0);assert.equal(a12Snapshot(s,"emoro",now).unroutedEvidence,undefined);
  const {acknowledgeA12Unrouted}=await import("@/lib/platform/workbench/a12/store");
  const ack=await acknowledgeA12Unrouted(d.query,{revision:s.revision,messageId:"neutral",now});assert.equal(ack.unrouted,0);
  await assert.rejects(acknowledgeA12Unrouted(d.query,{revision:s.revision,messageId:"neutral",now}),A12Conflict);
  const b=await sync();assert.equal(b.snapshot.unrouted,0);assert.equal((await loadA12State(d.query,"oro",now)).acknowledgedUnrouted.length,1);
 }finally{await d.close()}
});
test("A12 parity captures only immutable evidence, rejects duplicate sample writes; no production actions",async()=>{
 const d=await db();try{
  const source:A12GmailClient={configured:false,async read(){throw Error("no")}},calendar:A12CalendarClient={configured:false,async read(){throw Error("no")}};
  await runA12Sync({query:d.query,now,platformReader:async()=>platform(),gmail:source,calendar});
  const state=await loadA12State(d.query,"oro",now),rows=workbenchParityRows(state,now);
  const obs:ParityObservation={source:"synthetic",sampleDay:"2026-12-29",observedAt:now,sourceComplete:true,workbenchFresh:false,criticalReachable:false,rollbackVerified:false,receipts:{active_jobs:["fixture"],contacting_tenant:["fixture"],new_work_order:["fixture"],today_route:["fixture"],critical_alert:["fixture"]},slack:rows,workbench:rows};
  const r=compareParity(obs);assert.equal(await recordParity(d.query,r),true);assert.equal(await recordParity(d.query,r),false);
  await assert.rejects(d.query("UPDATE platform.workbench_slack_parity SET result_json='{}'"),/cannot be deleted/);
  assert.equal(retirementReview([r],"2026-12-29").eligible,false);
 }finally{await d.close()}
});

test("A12 refuses live Neon-only workbench while legacy Notion still owns jobs",async()=>{
 await assert.rejects(openA12Query({PLATFORM_WORKBENCH_PERSISTENCE_ENABLED:"1",PLATFORM_NEON_PRIMARY:"1",PLATFORM_NEON_ONLY:"0"}),/Link storage unavailable/);
});

test("A12 same property and duplicate calendar event cannot verify the wrong access contact",async()=>{
 const {calendarEventMatchesJob}=await import("@/lib/platform/workbench/reconcile");
 const other={...job1,jobId:"syn-duplicate",tenantName:"Different synthetic access party"};
 const merged=mergeCalendarBatch([],{events:[cal("emoro")],nextToken:"c1",full:true,expired:false},"emoro",known([job1,other]),now);
 assert.equal(merged.records[0]?.state,"unverified");assert.equal(merged.evidence.length,0);
 const cancelled=mergeCalendarBatch(merged.records,{events:[cal("emoro","cancelled")],nextToken:"c2",full:false,expired:false},"emoro",known([job1,other]),later);
 assert.equal(cancelled.records[0]?.state,"unverified");assert.equal(cancelled.evidence.length,0);
 const unbound={eventId:"unrelated",business:"emoro" as const,address:job1.address,start:tomorrow,summary:"Other access party",verification:"confirmed" as const};
 assert.equal(calendarEventMatchesJob(unbound,{...job1,calendarEventId:undefined}),false);
 assert.equal(calendarEventMatchesJob({...unbound,eventId:"same-event",jobId:other.jobId},job1),false);
});

test("A12 known outbound intro is not a duplicate intro instruction and unrelated quote reply is not a tenant draft",async()=>{
 const {evaluateJobRules}=await import("@/lib/platform/workbench/intelligence/rules");
 const {buildIntelligenceDraft}=await import("@/lib/platform/workbench/intelligence/drafts");
 const current={...active,status:"Contacting Tenant 1",introStatus:"",tenantPhone:"0400000000",updatedAt:now};
 const intro:WorkbenchEvidenceEvent={source:"gmail",business:"emoro",externalId:"sent-intro",threadId:"thread-new",boundJobId:current.jobId,direction:"outbound",summary:"Outbound: Repair Request at Synthetic Ave",occurredAt:now};
 const rules=evaluateJobRules({job:current,evidence:[intro],calendarEvents:[],dataStale:false,now:later});
 assert.match(rules.currentBlocker,/Intro sent; access\/booking not verified/);assert.equal(rules.missingSteps.includes("intro"),false);assert.equal(buildIntelligenceDraft({job:current,rules}),undefined);
 const quote={...intro,externalId:"inbound-quote",direction:"inbound" as const,summary:"Inbound: Engineering quotation",occurredAt:later};
 const received=evaluateJobRules({job:current,evidence:[intro,quote],calendarEvents:[],dataStale:false,now:later});
 assert.match(received.currentBlocker,/Latest matched email includes a quotation/);assert.equal(buildIntelligenceDraft({job:current,rules:received}),undefined);
 const closed=evaluateJobRules({job:{...current,status:"Complete"},evidence:[{...intro,summary:"Delivery failure — bounced"}],calendarEvents:[],dataStale:false,now:later});
 assert.match(closed.suggestedNextStep,/No further outreach/);assert.equal(buildIntelligenceDraft({job:current,rules:closed}),undefined);
});

test("A12 real isolated PG approval records review only, rejects wrong business and stale retry",async()=>{
 const d=await db();
 try{
  // The minimal PG fixture omits these existing working-schema columns; reproduce them locally only.
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS edited_at timestamptz, ADD COLUMN IF NOT EXISTS status_raw text, ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false");
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,edited_at) VALUES($1,'emoro','Synthetic isolated fixture',$2,'contact_pending',$3)",[job1.jobId,job1.status,now]);
  const gmail:A12GmailClient={configured:true,async read(){return {messages:[mail({headers:{from:"pm@example.invalid",to:"info.emoro@orosvc.com",subject:"Booking confirmed"}})],historyId:"100",full:true,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(){return {events:[],nextToken:"cal",full:true,expired:false}}};
  await runA12Sync({query:d.query,now,platformReader:async()=>platform([job1]),gmail,calendar});
  const s=await loadA12State(d.query,"oro",now);const item=s.reviews.find(r=>r.kind==="booking_conflict"&&r.jobId===job1.jobId);assert.ok(item);
  const input={revision:s.revision,business:item.business,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,action:"approve" as const,now:later};
  await assert.rejects(reviewA12Item(d.query,{...input,business:"emporo"}),A12Conflict);
  const approved=await reviewA12Item(d.query,input);assert.equal(approved.reviews.find(r=>r.id===item.id)?.status,"approved");
  await assert.rejects(reviewA12Item(d.query,input),A12Conflict);
  const [row]=await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[job1.jobId]);assert.equal(row.status,job1.status);
  assert.equal((await d.query("SELECT * FROM platform.email_outbox")).length,0);
 }finally{await d.close()}
});

test("A12 review endpoint denies requests with no authenticated staff session or incorrect origin",async()=>{
 const {POST}=await import("@/app/jobs/api/workbench/review/route");
 const body=JSON.stringify({action:"approve",business:"emoro",revision:0,idempotencyKey:"synthetic",evidenceSnapshotHash:"invalid"});
 const anon=await POST(new Request("https://www.orosvc.com/jobs/api/workbench/review",{method:"POST",body}));assert.equal(anon.status,401);
 const bad=await POST(new Request("https://www.orosvc.com/jobs/api/workbench/review",{method:"POST",body,headers:{origin:"https://example.invalid"}}));assert.equal(bad.status,403);
});

test("A9 production admission remains valid after exact 074 schema-only migration; tampered registry fails closed",async()=>{
 const d=await db();try{
  const {N2_MIGRATION_ID,N2_MIGRATION_SHA256,N2_WORKING_TARGET}=await import("@/lib/platform/cutover/n2-formal-schema");
  const {runN2OwnerPreflight}=await import("@/lib/platform/cutover/n2-owner-preflight");
  const query:typeof d.query=async(sql,params)=>sql.includes("current_setting('neon.branch_id'")?[{...N2_WORKING_TARGET,host:"192.0.2.1"}] as never[]:d.query(sql,params);
  const env={VERCEL_ENV:"production",VERCEL_GIT_COMMIT_SHA:"a".repeat(40)};
  const probe=(flags:Record<string,string>={})=>runN2OwnerPreflight({env:{...env,...flags},open:async()=>({query,branch:N2_WORKING_TARGET.branch})});
  assert.deepEqual(await probe(),{wrote:false,deploymentSha:env.VERCEL_GIT_COMMIT_SHA,authorityEnabled:false,aggregatesEnabled:false,ok:true,identityVerified:true,registry:"not_installed"});
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.n2_apply_approved='1'");await q(readFileSync(new URL("../db/migrations/"+N2_MIGRATION_ID,import.meta.url),"utf8"));await q("SELECT platform.register_schema_migration($1,$2,'fixture','synthetic')",[N2_MIGRATION_ID,N2_MIGRATION_SHA256])});
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  const enabled=await probe({PLATFORM_N2_AUTHORITY_REQUIRED:"1",PLATFORM_N2_AGGREGATES_ENABLED:"1"});
  assert.deepEqual(enabled,{wrote:false,deploymentSha:env.VERCEL_GIT_COMMIT_SHA,authorityEnabled:true,aggregatesEnabled:true,ok:true,identityVerified:true,registry:"empty"});
  await d.query("ALTER TABLE platform.job_source_automation_holds DISABLE TRIGGER n2_holds_no_truncate");
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_074_incomplete"});
  assert.equal((await probe()).ok,false);
 }finally{await d.close()}
});


test("A9 production admission refuses an orphan N2 registry without 074 ledger",async()=>{
 const d=await db();try{
  await d.query("CREATE TABLE platform.job_source_alias (id text)");
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_074_ledger_mismatch"});
 }finally{await d.close()}
});

test("A12 staff match choice is exact, revision-bound, durable through sync and invalidated when the candidate scope changes",async()=>{
 const d=await db();try{
  const {emptyA12State,chooseA12Match,reopenA12Match}=await import("@/lib/platform/workbench/a12/store");
  const {reconcileWorkbenchEvidence,resolvedEvidenceMatch}=await import("@/lib/platform/workbench/reconcile");
  const first={...job1,calendarEventId:undefined,bookingConfirmed:false,scheduled:undefined,address:"1 Synthetic St"},other={...job2,address:first.address,calendarEventId:undefined,bookingConfirmed:false,scheduled:undefined};
  const jobs=[first,other];
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_raw text,ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false,ADD COLUMN IF NOT EXISTS edited_at timestamptz,ADD COLUMN IF NOT EXISTS email_thread_id text");
  for(const j of jobs)await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,status_raw,contact_state,address,work_order_number,email_thread_id,edited_at) VALUES($1,$2,'Synthetic',$3,$3,'contact_pending',$4,$5,$6,$7)",[j.jobId,j.business,j.status,j.address,j.workOrderNumber,j.emailThreadId,now]);
  const ev:WorkbenchEvidenceEvent={source:"gmail",business:"emoro",externalId:"choice-1",threadId:"new-fixture",address:first.address,summary:"Quote follow-up",occurredAt:now};
  const none={...ev,externalId:"choice-none",summary:"Unrelated correspondence"};
  const initial=emptyA12State();initial.updatedAt=now;initial.jobs=jobs;initial.evidence=[ev,none];
  initial.cursors=(["platform","gmail"] as const).map(source=>({source,business:"emoro",windowStart:now,windowEnd:later,cursorToken:"fixture",lastSuccessAt:now,lastError:"",status:"healthy"}));
  initial.reviews=reconcileWorkbenchEvidence({jobs,evidence:initial.evidence,calendarEvents:[],cursors:initial.cursors,now}).reviewItems;
  const seeded=await commitA12State(d.query,0,initial);
  const item=seeded.reviews.find(i=>i.payload.externalId===ev.externalId)!;
  const args={revision:seeded.revision,business:"emoro" as const,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,now};
  const beforeJobs=await d.query("SELECT to_jsonb(j) AS j FROM platform.jobs j ORDER BY notion_id"),beforeEv=await d.query("SELECT external_id,payload_hash,payload_json FROM platform.workbench_evidence_events ORDER BY external_id");
  await assert.rejects(chooseA12Match(d.query,{...args,jobId:other.jobId}),A12Conflict);
  await assert.rejects(chooseA12Match(d.query,{...args,jobId:"not-a-candidate"}),A12Conflict);
  await assert.rejects(chooseA12Match(d.query,{...args,jobId:first.jobId,evidenceSnapshotHash:"changed"}),A12Conflict);
  const chosen=await chooseA12Match(d.query,{...args,jobId:first.jobId});
  assert.equal(chosen.matchChoices.length,1);assert.equal(chosen.matchChoices[0].jobId,first.jobId);
  assert.equal(resolvedEvidenceMatch(ev,jobs,chosen.matchChoices).matchedJobId,first.jobId);
  assert.equal(chosen.reviews.find(i=>i.id===item.id)?.status,"approved");
  await assert.rejects(chooseA12Match(d.query,{...args,jobId:first.jobId}),A12Conflict);
  const otherItem=chosen.reviews.find(i=>i.payload.externalId===none.externalId)!;
  const noMatch=await chooseA12Match(d.query,{revision:chosen.revision,business:"emoro",idempotencyKey:otherItem.idempotencyKey,evidenceSnapshotHash:otherItem.evidenceSnapshotHash,jobId:null,now});
  assert.equal(resolvedEvidenceMatch(none,jobs,noMatch.matchChoices).choiceState,"none");
  assert.deepEqual(await d.query("SELECT to_jsonb(j) AS j FROM platform.jobs j ORDER BY notion_id"),beforeJobs);
  assert.deepEqual(await d.query("SELECT external_id,payload_hash,payload_json FROM platform.workbench_evidence_events ORDER BY external_id"),beforeEv);
  const gmail:A12GmailClient={configured:true,async read(){return {messages:[],historyId:"100",full:true,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(){return {events:[],nextToken:"cal",full:true,expired:false}}};
  await runA12Sync({query:d.query,now:later,platformReader:async()=>platform(jobs),gmail,calendar});
  const synced=await loadA12State(d.query,"oro",later);
  assert.equal(synced.matchChoices.length,2);assert.equal(synced.reviews.some(i=>i.kind==="ambiguous_match"&&i.status==="pending"),false);
  assert.equal(resolvedEvidenceMatch(ev,jobs,synced.matchChoices).matchedJobId,first.jobId);
  assert.deepEqual(await d.query("SELECT matched_job_id,match_status FROM platform.workbench_evidence_events WHERE external_id=$1",[ev.externalId]),[{matched_job_id:first.jobId,match_status:"matched"}]);
  const approved=synced.reviews.find(i=>i.payload.externalId===ev.externalId&&i.status==="approved")!;
  assert.ok(approved);
  const reopened=await reopenA12Match(d.query,{revision:synced.revision,business:"emoro",idempotencyKey:approved.idempotencyKey,evidenceSnapshotHash:approved.evidenceSnapshotHash,now:later});
  assert.equal(resolvedEvidenceMatch(ev,jobs,reopened.matchChoices).choiceState,"changed");
  const again=reopened.reviews.find(i=>i.status==="pending"&&i.payload.externalId===ev.externalId)!;
  assert.equal(again.draftVersion,2);
  const corrected=await chooseA12Match(d.query,{revision:reopened.revision,business:"emoro",idempotencyKey:again.idempotencyKey,evidenceSnapshotHash:again.evidenceSnapshotHash,jobId:first.jobId,now:later});
  assert.equal(resolvedEvidenceMatch(ev,jobs,corrected.matchChoices).choiceState,"selected");
  assert.equal(corrected.matchChoices.filter(c=>c.externalId===ev.externalId).length,2);
  assert.ok(corrected.matchChoices.find(c=>c.externalId===ev.externalId&&c.version===1)?.reopenedAt);
  const extra={...first,jobId:"another-fixture",workOrderNumber:"EMB-extra",emailThreadId:"another"};
  const changedJobs=[...jobs,extra];
  await runA12Sync({query:d.query,now:later,platformReader:async()=>platform(changedJobs),gmail,calendar});
  const changed=await loadA12State(d.query,"oro",later);
  assert.equal(resolvedEvidenceMatch(ev,changedJobs,changed.matchChoices).choiceState,"changed");
  const reviewAgain=changed.reviews.find(i=>i.payload.externalId===ev.externalId);
  assert.ok(reviewAgain);assert.equal(reviewAgain.draftVersion,3);assert.equal(reviewAgain.status,"pending");
  assert.deepEqual(await d.query("SELECT matched_job_id,match_status FROM platform.workbench_evidence_events WHERE external_id=$1",[ev.externalId]),[{matched_job_id:null,match_status:"ambiguous_manual"}]);
  assert.deepEqual(await d.query("SELECT external_id,payload_hash,payload_json FROM platform.workbench_evidence_events ORDER BY external_id"),beforeEv);
  assert.deepEqual(await d.query("SELECT to_jsonb(j) AS j FROM platform.jobs j ORDER BY notion_id"),beforeJobs);
 }finally{await d.close()}
});

test("A9 admission permits only exact registered 076 field draft schema and refuses orphan or tampered storage",async()=>{
 const d=await db();try{
  const {N2_MIGRATION_ID,N2_MIGRATION_SHA256}=await import("@/lib/platform/cutover/n2-formal-schema");
  const {FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256}=await import("@/lib/platform/reports/plumbing/field-draft-schema");
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.n2_apply_approved='1'");await q(readFileSync(new URL("../db/migrations/"+N2_MIGRATION_ID,import.meta.url),"utf8"));await q("SELECT platform.register_schema_migration($1,$2,'fixture','synthetic')",[N2_MIGRATION_ID,N2_MIGRATION_SHA256])});
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.report_field_draft_apply_approved='1'");await q(readFileSync(new URL("../db/migrations/"+FIELD_DRAFT_MIGRATION,import.meta.url),"utf8"));});
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_076_ledger_mismatch"});
  await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','synthetic')",[FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256]);
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  await d.query("ALTER TABLE platform.job_report_drafts DROP CONSTRAINT report_field_payload_check");
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_076_incomplete"});
 }finally{await d.close()}
});

test("A9 admission permits only exact registered 077 append-only catalogue after 076",async()=>{
 const d=await db();try{
  const {N2_MIGRATION_ID,N2_MIGRATION_SHA256}=await import("@/lib/platform/cutover/n2-formal-schema");
  const {FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256}=await import("@/lib/platform/reports/plumbing/field-draft-schema");
  const {SERVICE_LIBRARY_MIGRATION,SERVICE_LIBRARY_MIGRATION_SHA256,serviceLibrarySchemaStatus}=await import("@/lib/platform/service-catalogue/library-runtime");
  const sql=(name:string)=>readFileSync(new URL("../db/migrations/"+name,import.meta.url),"utf8");
  const register=(q:typeof d.query,id:string,checksum:string)=>q("SELECT platform.register_schema_migration($1,$2,'fixture','synthetic')",[id,checksum]);
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.n2_apply_approved='1'");await q(sql(N2_MIGRATION_ID));await register(q,N2_MIGRATION_ID,N2_MIGRATION_SHA256)});
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.report_field_draft_apply_approved='1'");await q(sql(FIELD_DRAFT_MIGRATION));await register(q,FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256)});
  assert.equal(await serviceLibrarySchemaStatus(d.query),"absent");assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  await assert.rejects(runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.service_library_apply_approved='1'");await q(sql(SERVICE_LIBRARY_MIGRATION));}),/isolated-only|exact approved/);
  assert.equal(await serviceLibrarySchemaStatus(d.query),"absent");
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.service_library_isolated_approved='1'");await q(sql(SERVICE_LIBRARY_MIGRATION));});
  assert.equal(await serviceLibrarySchemaStatus(d.query),"partial");assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_077_ledger_mismatch"});
  await register(d.query,SERVICE_LIBRARY_MIGRATION,SERVICE_LIBRARY_MIGRATION_SHA256);
  assert.equal(await serviceLibrarySchemaStatus(d.query),"ready");assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:true});
  assert.deepEqual(await d.query("SELECT count(*)::int AS n FROM platform.service_catalogue"),[{n:0}]);
  await d.query("ALTER TABLE platform.service_catalogue DISABLE TRIGGER service_library_immutable");
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:d.query,mode:"production"}),{ok:false,reason:"schema_077_incomplete"});
 }finally{await d.close()}
});

test("A12 restricted login loads durable Review with workflow fence metadata but no workflow_rel access",async()=>{
 const d=await db();
 const role="a12_fence_"+d.schema.slice(3);
 let pool:pg.Pool|undefined;
 let created=false;
 try{
  // Deliberately keep the independently owned workflow schema inaccessible to A12.
  // The installed 078 receipt is a regular table; only its catalog identity is needed.
  await d.query(`ALTER TABLE platform.jobs ADD COLUMN wf_org text, ADD COLUMN wf_phase text NOT NULL DEFAULT 'legacy',
    ADD COLUMN wf_authority_revision bigint, ADD COLUMN wf_case_revision bigint;
    CREATE SCHEMA workflow_rel; REVOKE ALL ON SCHEMA workflow_rel FROM PUBLIC;
    CREATE TABLE workflow_rel.receipt(id text);`);
  const gmail:A12GmailClient={configured:true,async read(){return {messages:[],historyId:"100",full:true,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(){return {events:[],nextToken:"fixture",full:true,expired:false}}};
  await runA12Sync({query:d.query,now,platformReader:async()=>platform(),gmail,calendar});
  const password=randomBytes(24).toString("hex");
  await d.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  created=true;
  await d.query(`GRANT USAGE ON SCHEMA platform TO "${role}";
    GRANT SELECT(notion_id,business,wf_org,wf_phase) ON platform.jobs TO "${role}";
    GRANT SELECT,UPDATE ON platform.workbench_a12_state,platform.workbench_sync_cursors,platform.workbench_evidence_events,
      platform.workbench_calendar_events,platform.workbench_review_items TO "${role}";`);
  const url=new URL(d.url);url.username=role;url.password=password;
  pool=new pg.Pool({connectionString:url.href,max:2});pool.on("error",()=>undefined);
  const q:Query=attachPgPoolTransaction(async(sql,params=[])=>(await pool!.query(sql,params)).rows as never[],pool);
  assert.deepEqual(await q("SELECT has_schema_privilege(current_user,'workflow_rel','USAGE') AS allowed"),[{allowed:false}]);
  // Reproduce the live failure without the fix: name resolution requires schema USAGE.
  await assert.rejects(q("SELECT to_regclass('workflow_rel.receipt')"),/permission denied for schema workflow_rel/);
  assert.equal(await workflowFenceInstalled(q,{}),true);
  const state=await loadA12State(q,"oro",now);
  assert.equal(state.revision,1);
  const view=await visibleA12Snapshot(state,q,"fixture.staff@example.test","all");
  assert.equal(view.durable,true);
  assert.equal(view.revision,1);
  await assert.rejects(q("SELECT * FROM workflow_rel.receipt"),/permission denied for schema workflow_rel/);
  // Do not turn an incomplete or spoofed authority schema into a legacy fallback.
  await d.query("ALTER TABLE workflow_rel.receipt RENAME TO receipt_fixture");
  await assert.rejects(workflowFenceInstalled(q,{}),/missing or partial/);
  await d.query("CREATE VIEW workflow_rel.receipt AS SELECT id FROM workflow_rel.receipt_fixture");
  await assert.rejects(workflowFenceInstalled(q,{}),/unverified/);
  await d.query("DROP VIEW workflow_rel.receipt; DROP TABLE workflow_rel.receipt_fixture; ALTER TABLE platform.jobs DROP COLUMN wf_org, DROP COLUMN wf_phase, DROP COLUMN wf_authority_revision, DROP COLUMN wf_case_revision");
  assert.equal(await workflowFenceInstalled(q,{}),false);
  await assert.rejects(workflowFenceInstalled(q,{PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1"}),/missing or partial/);
 }finally{
  try{if(pool)await pool.end();if(created){await d.query(`DROP OWNED BY "${role}"`);await d.query(`DROP ROLE "${role}"`);}}
  finally{await d.close();}
 }
});



test("A12 sync rejects an apparently healthy empty or partial source before writing or reading providers",async()=>{
 const d=await db();
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false, ADD COLUMN IF NOT EXISTS customer_id text, ADD COLUMN IF NOT EXISTS address text, ADD COLUMN IF NOT EXISTS title text");
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,address,status,contact_state,inactive) VALUES($1,'emoro','Synthetic isolated fixture','1 Fictional St',$2,'contact_pending',false),($3,'emporo','Synthetic isolated fixture','2 Fictional St',$4,'contact_pending',false)",[job1.jobId,job1.status,job2.jobId,job2.status]);
  const gmail:A12GmailClient={configured:true,async read(){return {messages:[],historyId:"100",full:true,expired:false}}};
  const calendar:A12CalendarClient={configured:true,async read(){return {events:[],nextToken:"fixture",full:true,expired:false}}};
  await runA12Sync({query:d.query,now,platformReader:async()=>platform([job1,job2]),gmail,calendar});
  const before=await loadA12State(d.query,"oro",now);
  let providerCalls=0;
  const stoppedGmail:A12GmailClient={configured:true,async read(){providerCalls++;return {messages:[],historyId:"101",full:true,expired:false}}};
  const stoppedCalendar:A12CalendarClient={configured:true,async read(){providerCalls++;return {events:[],nextToken:"new",full:true,expired:false}}};
  for(const jobs of [[],[job1]]){
    await assert.rejects(runA12Sync({query:d.query,now:later,platformReader:async()=>platform(jobs),gmail:stoppedGmail,calendar:stoppedCalendar}),/coverage could not be verified/);
    assert.equal(providerCalls,0);
    const after=await loadA12State(d.query,"oro",later);
    assert.equal(after.revision,before.revision);
    assert.deepEqual(after.jobs,before.jobs);
    assert.deepEqual(after.cursors,before.cursors);
  }
  // An explicitly inactive row is a legitimate, independently checkable removal.
  await d.query("UPDATE platform.jobs SET inactive=true WHERE notion_id=$1",[job2.jobId]);
  await runA12Sync({query:d.query,now:later,platformReader:async()=>platform([job1]),gmail,calendar});
  const archived=await loadA12State(d.query,"oro",later);
  assert.equal(archived.revision,before.revision+1);
  assert.deepEqual(archived.jobs.map(j=>j.jobId),[job1.jobId]);
 }finally{await d.close()}
});
