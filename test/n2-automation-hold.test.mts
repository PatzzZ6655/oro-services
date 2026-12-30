import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import {flushNativeIntros} from "@/lib/platform/intro/flush";
import {sendNativeIntro} from "@/lib/platform/intro/send";
import {flushCompletionEmails,queueCompletionEmail} from "@/lib/platform/completion/run";
import {flushPmReviewEmails,placePmReview} from "@/lib/platform/pm-review/run";
import {testBranchId} from "@/lib/platform/automations/types";
const id="a".repeat(32),alias="b".repeat(32),ordinary="d".repeat(32),history="e".repeat(32),sha="f".repeat(64);
const oldEnvironment=process.env.PLATFORM_N2_AUTHORITY_REQUIRED;
const seed=async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","017_platform_job_status.sql","018_platform_key_flow.sql","023_visit_alerts.sql","028_intro_emails.sql","031_completion_emails.sql","033_pm_review_emails.sql"]});
 try{
  await db.query("ALTER TABLE platform.jobs ADD COLUMN inactive boolean DEFAULT false;ALTER TABLE platform.completion_emails ADD COLUMN to_address text NOT NULL DEFAULT '';ALTER TABLE platform.pm_review_emails ADD COLUMN to_address text NOT NULL DEFAULT ''");
  await db.query(readFileSync(new URL("../db/drafts/n2-authority-candidate.sql",import.meta.url),"utf8"));
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at) VALUES($1,'emporo','Fixture','Quoting','has_contact','2026-11-20T00:00:00Z'),($2,'emoro','Fixture','Quoting','has_contact','2026-12-20T00:00:00Z'),($3,'emporo','Fixture','Quoting','has_contact','2026-11-20T00:00:00Z')",[id,ordinary,history]);
  const req={jobId:id,business:"emporo" as const,expectedRevision:0,to:"prepared" as const,evidenceSha256:sha,approvalRef:"synthetic"};
  await transitionN2Authority(db.query,{...req,aliases:[alias]});await transitionN2Authority(db.query,{...req,expectedRevision:1,to:"promoted"});
  await db.query("INSERT INTO platform.job_calendar_historical_holds VALUES($1,'emoro','emporo','historical','2026-11-20T10:00:00+11:00',0,$2)",[history,sha]);
  return db;
 }catch(e){await db.close();throw e}
};
test("N2 legacy email automation holds canonical, stale alias and archival jobs without consuming queues; ordinary work continues",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 try{
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  const guard=await openN2AutomationGuard(d.query);assert.ok(guard);for(const job of [id,alias,history,"invalid",null])assert.equal(await guard(job),true);assert.equal(await guard(ordinary),false);
  const ids=[id,alias,history,ordinary];
  for(const job of ids){
   await d.query("INSERT INTO platform.intro_emails(job_id,business,status,subject,body,html,to_address,queued_at) VALUES($1,'emoro','queued','Fixture','Fixture','<p>Fixture</p>','fixture@example.test',now())",[job]);
   await d.query("INSERT INTO platform.completion_emails(job_id,business,status,subject,html,to_address,queued_at) VALUES($1,'emoro','queued','Fixture','<p>Fixture</p>','fixture@example.test',now())",[job]);
   await d.query("INSERT INTO platform.pm_review_emails(job_id,business,status,score,subject,body,to_address,queued_at,kind) VALUES($1,'emoro','queued',8,'Fixture','Fixture','fixture@example.test',now(),'pm')",[job]);
  }
  let reads=0,writes=0,mails=0,markers=0;
  const mail=async()=>{mails++;return {sent:true,messageId:"synthetic"}};
  const notion={read:async(jobId:string)=>{assert.equal(jobId,ordinary);reads++;return {status:"",payload:""}},write:async(jobId:string)=>{assert.equal(jobId,ordinary);writes++;return true}};
  const dry=await flushNativeIntros({open:async()=>({query:d.query,branch:testBranchId}),notion,mail,dryRun:true,fixtureHoldCapture:true});assert.equal(dry.ok,true);if(dry.ok)assert.equal(dry.flush.held,3);assert.equal(mails,0);assert.equal((await deskN2HoldReview(d.query,"emporo")).items.length,0);
  const intro=await flushNativeIntros({open:async()=>({query:d.query,branch:testBranchId}),notion,mail,fixtureHoldCapture:true});assert.ok(intro.ok);assert.equal(intro.flush.sent,1);assert.equal(intro.flush.held,3);
  const completion=await flushCompletionEmails({query:d.query,mail,fixtureHoldCapture:true,markEmailed:async job=>{assert.equal(job,ordinary);markers++;return true}});assert.equal(completion.sent,1);assert.equal(completion.held,3);
  const pm=await flushPmReviewEmails({query:d.query,mail,fixtureHoldCapture:true});assert.equal(pm.sent,1);assert.equal(pm.held,3);assert.equal(mails,3);assert.equal(reads,1);assert.equal(writes,1);assert.equal(markers,1);
  for(const table of ["intro_emails","completion_emails","pm_review_emails"]){
   const rows=await d.query<{job_id:string;status:string}>(`SELECT job_id,status FROM platform.${table} ORDER BY job_id`);
   assert.equal(rows.length,4);for(const row of rows)assert.equal(row.status,row.job_id===ordinary?"sent":"queued");
  }
  const again=await flushPmReviewEmails({query:d.query,mail,fixtureHoldCapture:true});assert.equal(again.held,3);assert.equal(again.sent,0);assert.equal(mails,3);
  const review=await deskN2HoldReview(d.query,"emporo");assert.equal(review.items.length,9);
  for(const flow of ["intro","completion","pm-review"])assert.equal(review.items.filter(i=>i.flow===flow).length,3);
  assert.ok(review.items.every(i=>i.dueAt));
  assert.equal((await deskN2HoldReview(d.query,"emoro")).items.length,0);
 }finally{if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});
test("N2 direct held intro/completion/review refuse before reading recipient/provider or mutating; low score queued remains pending",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 try{
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  const impossible=async()=>{throw Error("provider not allowed")};
  const intro=await sendNativeIntro({phones:["0430016655"],action:"send",business:"emoro",jobId:alias,address:"Fixture",pmAgency:"Fixture",desc:"Fixture",subject:"Fixture",body:"Fixture",tenants:[{name:"Fixture",email:"fixture@example.test"}]},{env:{PLATFORM_NATIVE_INTRO:"1"},open:async()=>({query:d.query,branch:testBranchId}),notion:{read:impossible,write:impossible},mail:impossible});assert.equal(intro.status,409);
  const completion=await queueCompletionEmail({phones:["0430016655"],env:{PLATFORM_NATIVE_COMPLETION_EMAIL:"1"},letter:{jobId:id,business:"emoro",address:"Fixture",names:["Fixture"],vacant:false,replyTo:""},query:d.query,mail:impossible,alreadyEmailed:impossible,markEmailed:impossible});assert.equal(completion.status,"refused");
  const review=await placePmReview({jobId:id,business:"emoro",address:"Fixture",score:8,comment:"Fixture",phones:["0430016655"],vacant:false,pmEmail:"fixture@example.test",tenantName:"Fixture",tenantEmail:"fixture@example.test",tenantReply:"",scheduleReply:"",query:d.query,env:{PLATFORM_NATIVE_PM_REVIEW_EMAIL:"1"},mail:impossible,alert:impossible});assert.equal(review.status,"refused");
  await d.query("INSERT INTO platform.pm_review_emails(job_id,business,status,score,kind,queued_at) VALUES($1,'emoro','pending',2,'low',now())",[alias]);
  const held=await flushPmReviewEmails({query:d.query,mail:impossible,alert:impossible,fixtureHoldCapture:true});assert.equal(held.held,1);assert.equal(held.reminded,0);assert.deepEqual(await d.query("SELECT status,reminded_at FROM platform.pm_review_emails"),[{status:"pending",reminded_at:null}]);assert.equal((await deskN2HoldReview(d.query,"emporo")).items.filter(i=>i.flow==="low-score").length,1);
 }finally{if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});

import {runChaseNag} from "@/lib/job-status/chase";
import {melbourneStart,runPreVisitAlerts,visitAlertSql} from "@/lib/job-status/pre-visit";
import {ensurePatAlertSeed} from "@/lib/job-status/pat-alerts";
import type {Query} from "@/lib/jobs/queries";
test("N2 critical chase and visit holds stay unacknowledged, unrelated due alert still delivered",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 try{
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  const env={CHASE_REMINDERS_ENABLED:"1",TELEGRAM_BOT_TOKEN:"synthetic",TELEGRAM_ALERT_CHAT_ID:"99",TELEGRAM_WEBHOOK_SECRET:"synthetic-test-secret"};
  const ids=[id,alias,history,ordinary];
  await d.query("UPDATE platform.jobs SET status_raw='Contacting Tenant 1'");
  for(const [n,job] of ids.entries())await d.query("INSERT INTO platform.tenant_chases(id,job_id,step,status_snapshot,next_status,recorded_at,phone,flow,address) VALUES($1,$2,1,'Contacting Tenant 1','Contacting Tenant 2','2026-12-26T00:00:00Z','0430016655','tenant','Fixture')",[String(n),job]);
  let delivered=0;const send=async()=>{delivered++;return true};
  const now=new Date("2026-12-30T00:00:00Z");
  const chase=await runChaseNag({query:d.query,env,now,send,fixtureHoldCapture:true});assert.equal(chase.held,3);assert.equal(chase.sent,1);assert.equal(delivered,1);assert.equal((await deskN2HoldReview(d.query,"emporo")).items.filter(i=>i.flow==="chase").length,3);
  const rows=await d.query<{job_id:string;reminded_at:string|null}>("SELECT job_id,reminded_at FROM platform.tenant_chases");
  for(const row of rows)assert.equal(Boolean(row.reminded_at),row.job_id===ordinary);
  const visits=ids.map((job,n)=>({visit_key:`fixture-${n}`,job_id:job,visit_date:"2026-12-30",visit_time:"12:00",scheduled_at:"",business:"emoro",address:"Fixture",status:"In Progress (Scheduled)",contact_state:"has_contact",tenants:"Fixture\t0430016655",alerted_start:""}));
  const query:Query=async(sql,params)=>sql===visitAlertSql?visits as never[]:d.query(sql,params);
  const pre=await runPreVisitAlerts({query,env,now:new Date(melbourneStart("2026-12-30","12:00")!-3600000),send});assert.equal(pre.held,3);assert.equal(pre.sent,1);assert.equal(delivered,2);
  assert.deepEqual(await d.query("SELECT job_id FROM platform.visit_alerts"),[{job_id:ordinary}]);
  await d.query("CREATE TABLE platform.pat_alert_seed(id text PRIMARY KEY,seeded_at timestamptz)");
  await assert.rejects(ensurePatAlertSeed({query:d.query,env:{PAT_ALERTS_REAL_JOBS:"1"}}),/do not reseed/);
  assert.deepEqual(await d.query("SELECT id FROM platform.pat_alert_seed"),[]);
 }finally{if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});

import {runAftercareReminders} from "@/lib/platform/drive/aftercare-reminder";
import {warrantyStartForReminder} from "@/lib/platform/drive/aftercare-actions";
import {pollIntroBounces} from "@/lib/platform/intro/bounce-run";
test("N2 archival warranty and intro bounce do not consume old identities; normal warranty still runs",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 try{
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  await d.query(readFileSync(new URL("../db/migrations/043_tenant_mute_and_bounce.sql",import.meta.url),"utf8"));
  const today="2026-12-30",start=warrantyStartForReminder(today);
  await d.query("UPDATE platform.jobs SET title='TEST Synthetic',address='TEST Fixture' WHERE notion_id=$1",[ordinary]);
  for(const [n,job] of [id,history,ordinary].entries())await d.query("INSERT INTO platform.warranties(notion_id,business,warranty_number,job_id,start_date) VALUES($1,$2,$3,$4,$5)",[`${n+1}`.repeat(32),job===ordinary?"emoro":"emporo",`fixture-${n}`,job,start]);
  let sent=0,provider=0;const forbid=async()=>{provider++;throw Error("provider call forbidden")};
  const warranty=await runAftercareReminders({env:{PLATFORM_NATIVE_AFTERCARE_RUN:"1",PLATFORM_NEON_ONLY:"1"},today,now:new Date("2026-12-30T00:00:00Z"),dryRun:false,fixtureHoldCapture:true,query:d.query,fetchImpl:forbid as typeof fetch,send:async()=>{sent++;return true}});
  assert.equal(warranty.held,2);assert.equal(warranty.sent,1);assert.equal(sent,1);assert.equal(provider,0);assert.equal((await deskN2HoldReview(d.query,"emporo")).items.filter(i=>i.flow==="warranty-reminder").length,2);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.billing_events WHERE action='reminded'"))[0]?.n,1);
  await d.query("INSERT INTO platform.intro_emails(job_id,business,status,subject,to_address,message_id,sent_at) VALUES($1,'emoro','sent','Fixture','fixture@example.test','<fixture@example.test>',now())",[alias]);
  const raw="Final-Recipient: rfc822; fixture@example.test\nOriginal-Message-ID: <fixture@example.test>\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 Unavailable\n";
  const bounce=await pollIntroBounces({query:d.query,mail:[raw]});assert.ok(bounce.ok);assert.equal(bounce.poll.held,1);assert.equal(bounce.poll.alerted,0);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.intro_bounces"))[0]?.n,0);
 }finally{if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});

import {attachQueryTransaction,queryTransactionRunner} from "@/lib/platform/invoices/query-transaction";
import {deskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
test("real pre-visit and bounce handler rehearse durable evidence for expired windows; ordinary visit still delivered",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 try{
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  await d.query(readFileSync(new URL("../db/migrations/043_tenant_mute_and_bounce.sql",import.meta.url),"utf8"));
  const env={CHASE_REMINDERS_ENABLED:"1",TELEGRAM_BOT_TOKEN:"synthetic",TELEGRAM_ALERT_CHAT_ID:"99",TELEGRAM_WEBHOOK_SECRET:"synthetic-test-secret"};
  const ids=[id,alias,history,ordinary];
  const visits=ids.map((job,n)=>({visit_key:`fixture-${n}`,job_id:job,visit_date:"2026-12-30",visit_time:"12:00",scheduled_at:"",business:"emoro",address:"Fixture",status:"In Progress (Scheduled)",contact_state:"has_contact",tenants:"Fixture\t0430016655",alerted_start:""}));
  const query:Query=attachQueryTransaction(async(sql,params)=>{
   if(sql===visitAlertSql){const alerted=await d.query<{job_id:string;alerted_start:string}>("SELECT job_id,alerted_start FROM platform.visit_alerts");return visits.map(v=>({...v,alerted_start:alerted.find(a=>a.job_id===v.job_id)?.alerted_start??""})) as never[]}
   return d.query(sql,params);
  },queryTransactionRunner(d.query)!);
  let sent=0;
  const send=async()=>{sent++;return true};
  const due=new Date(melbourneStart("2026-12-30","12:00")!-3600000);
  const first=await runPreVisitAlerts({query,env,now:due,send,fixtureHoldCapture:true});assert.equal(first.held,3);assert.equal(first.sent,1);
  const again=await runPreVisitAlerts({query,env,now:due,send,fixtureHoldCapture:true});assert.equal(again.held,3);assert.equal(again.sent,0);
  const expired=await runPreVisitAlerts({query,env,now:new Date(due.getTime()+3*3600000),send,fixtureHoldCapture:true});assert.equal(expired.held,undefined);
  assert.equal(sent,1);
  assert.deepEqual(await d.query("SELECT job_id FROM platform.visit_alerts"),[{job_id:ordinary}]);
  await d.query("INSERT INTO platform.intro_emails(job_id,business,status,subject,to_address,message_id,sent_at) VALUES($1,'emoro','sent','Fixture','fixture@example.test','<fixture@example.test>',now())",[alias]);
  const raw="Final-Recipient: rfc822; fixture@example.test\nOriginal-Message-ID: <fixture@example.test>\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 Unavailable\n";
  const dry=await pollIntroBounces({query:d.query,mail:[raw],dryRun:true,fixtureHoldCapture:true});assert.ok(dry.ok);assert.equal(dry.poll.held,1);
  assert.equal((await deskN2HoldReview(d.query,"emporo")).items.length,3);
  const bounce=await pollIntroBounces({query:d.query,mail:[raw,raw.replace(/\n/g,"\r\n")],fixtureHoldCapture:true});assert.ok(bounce.ok);assert.equal(bounce.poll.held,2);assert.equal(bounce.poll.alerted,0);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.intro_bounces"))[0]?.n,0);
  const review=await deskN2HoldReview(d.query,"emporo");assert.equal(review.status,"ready");
  assert.equal(review.items.length,4);assert.equal(review.items.filter(i=>i.flow==="intro-bounce").length,1);
  assert.equal(review.items.filter(i=>i.flow==="pre-visit").length,3);assert.equal(review.items.filter(i=>i.jobId===id).length,3);
  assert.ok(review.items.filter(i=>i.flow==="pre-visit").every(i=>new Date(i.dueAt!).getTime()===melbourneStart("2026-12-30","12:00")));
  assert.doesNotMatch(JSON.stringify(review),/fixture@example.test|fixture-0|source_event_sha256/);
  assert.equal((await deskN2HoldReview(d.query,"emoro")).items.length,0);
  // A failed ledger write blocks the attempted action; it is never interpreted
  // as recorded or acknowledged by the calling handler.
  const broken:Query=attachQueryTransaction(query,async()=>{throw Error("fixture ledger unavailable")});
  await assert.rejects(runPreVisitAlerts({query:broken,env,now:due,send,fixtureHoldCapture:true}),/fixture ledger unavailable/);
  assert.equal(sent,1);
 }finally{if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});

import {runReminderCheck} from "@/lib/job-status/reminders";
import {runDepartReminders} from "@/lib/jobs-app/depart-reminder";
import {runInvoiceReminders} from "@/lib/platform/billing/invoice-reminder-run";
import {runMissedSteps} from "@/lib/platform/aftercare/run";
import {nagFollowAlerts} from "@/lib/platform/feedback/telegram-live";
test("remaining scheduled handlers rehearse durable job-scoped holds, no automatic mutation or delivery",async()=>{
 const d=await seed();process.env.PLATFORM_N2_AUTHORITY_REQUIRED="1";
 const previousFetch=globalThis.fetch,previousAlerts=process.env.TELEGRAM_ALERTS_ENABLED;
 try{
  // All calls are directed at loopback PG or an injected no-network provider.
  globalThis.fetch=async()=>{throw Error("network not allowed in fixture")};
  await d.query(readFileSync(new URL("../db/drafts/n2-automation-hold-candidate.sql",import.meta.url),"utf8"));
  for(const name of ["019_platform_job_times.sql","037_depart_reminders.sql","015_platform_feedback.sql","016_platform_follow_up.sql","032_feedback_score.sql"])await d.query(readFileSync(new URL("../db/migrations/"+name,import.meta.url),"utf8"));
  await d.query("ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS pm_email text");
  await d.query("UPDATE platform.jobs SET status='Quote (Approved)',status_raw='Quote (Approved)' WHERE notion_id=$1",[id]);
  await d.query("INSERT INTO platform.tenant_chases(id,job_id,step,status_snapshot,next_status,recorded_at,phone,flow,address,when_date,when_time) VALUES('key-fixture',$1,0,'Quote (Approved)','In Progress','2026-12-26T00:00:00Z','0430016655','collect','Fixture','2026-12-30','09:00')",[id]);
  let sent=0;
  const forbid=async()=>{sent++;throw Error("must not send or fetch for a held job")};
  const env={PLATFORM_NEON_ONLY:"1",CHASE_REMINDERS_ENABLED:"1",TELEGRAM_BOT_TOKEN:"synthetic",TELEGRAM_ALERT_CHAT_ID:"99",TELEGRAM_WEBHOOK_SECRET:"synthetic-test-secret",NOTION_TOKEN:""};
  const now=new Date("2026-12-30T00:00:00Z");
  const keys=await runReminderCheck({query:d.query,env,now,send:forbid,fixtureHoldCapture:true});
  assert.equal(keys.keys,0);assert.equal(keys.quoteApproved,0);assert.equal((await d.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",[id]))[0]?.status,"Quote (Approved)");
  assert.deepEqual(await d.query("SELECT asked_at FROM platform.tenant_chases WHERE id='key-fixture'"),[{asked_at:null}]);
  await d.query("INSERT INTO platform.job_tenants(id,job_id,business,name,phone) VALUES('tenant-fixture',$1,'emporo','Synthetic','0430016655')",[id]);
  await d.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time) VALUES('depart-fixture',$1,1,'2026-12-30','12:00')",[id]);
  const visitNow=new Date(melbourneStart("2026-12-30","12:00")!-15*60000);
  const depart=await runDepartReminders({query:d.query,now:visitNow,env:{PLATFORM_NATIVE_DEPART_REMINDER:"1"},dryRun:false,send:forbid,fixtureHoldCapture:true});
  assert.equal(depart.held,1);assert.equal(depart.sent,0);assert.deepEqual(await d.query("SELECT job_id FROM platform.depart_reminders"),[]);
  await d.query("INSERT INTO platform.billing_docs(kind,business,job_id,number,revision,status,invoice_type,is_test,created_by,sections,issue_date) VALUES('invoice','emporo',$1,'EMP_INV_SYNTH',1,'issued','final',false,'fixture','{}','2026-10-01')",[id]);
  const invoice=await runInvoiceReminders({query:d.query,env:{PLATFORM_NEON_ONLY:"1",PLATFORM_INVOICE_LIVE:"1"},today:"2026-12-30",dryRun:false,loadPm:forbid,send:forbid,fixtureHoldCapture:true});
  assert.equal(invoice.held,1);assert.equal(invoice.sent,0);assert.deepEqual(await d.query("SELECT id FROM platform.billing_events WHERE action='reminded'"),[]);
  // Source projection fixture isolates unrelated, older schema columns while
  // the real handler, held authority resolution, write guard and review use PG.
  const missedQuery:Query=attachQueryTransaction(async(sql,params)=>sql.includes("AS visit_state")?[{id,business:"emporo",address:"Fixture",status:"Contacting Tenant 1",created_at:"2026-12-20",scheduled_at:"",completed_at:"",has_invoice:false,issue_date:"",invoice_status:"",paid:false,latest_visit:"",visit_id:"",visit_state:"",invoice_id:""}] as never[]:d.query(sql,params),queryTransactionRunner(d.query)!);
  const missed=await runMissedSteps({query:missedQuery,today:"2026-12-30",dryRun:false,env:{PLATFORM_NEON_ONLY:"1",PLATFORM_NATIVE_AFTERCARE:"1"},send:forbid,fixtureHoldCapture:true});
  assert.equal(missed.held,1);assert.equal(missed.sent,0);
  await d.query("UPDATE platform.jobs SET needs_follow_up=true WHERE notion_id=$1",[id]);
  await d.query("INSERT INTO platform.feedback(id,job_id,business,stars,follow_state) VALUES('feedback-fixture',$1,'emporo',2,'open')",[id]);
  process.env.TELEGRAM_ALERTS_ENABLED="1";
  const feedback=await nagFollowAlerts(d.query,testBranchId,now,forbid as typeof fetch,true);
  assert.equal(feedback.held,1);assert.equal(feedback.sent,0);
  const review=await deskN2HoldReview(d.query,"emporo");
  for(const flow of ["keys","quote-approved","depart-reminder","invoice-reminder","missed-steps","feedback"])assert.equal(review.items.filter(i=>i.flow===flow).length,1,flow);
  assert.equal((await deskN2HoldReview(d.query,"emoro")).items.length,0);assert.equal(sent,0);
 }finally{globalThis.fetch=previousFetch;if(previousAlerts===undefined)delete process.env.TELEGRAM_ALERTS_ENABLED;else process.env.TELEGRAM_ALERTS_ENABLED=previousAlerts;if(oldEnvironment===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=oldEnvironment;await d.close()}
});
