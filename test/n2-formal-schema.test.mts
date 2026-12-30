import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {N2_MIGRATION_ID,N2_MIGRATION_SHA256,N2_PREVIOUS_MIGRATION,N2_PREVIOUS_SHA256,N2_WORKING_TARGET,n2FormalSchemaReady} from "@/lib/platform/cutover/n2-formal-schema";
import {n2SchemaInstalled,openN2Runtime,openN2AggregateRuntime} from "@/lib/platform/cutover/n2-runtime";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {recordN2FormalHoldEvidence,deskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
import {runPreVisitAlerts,melbourneStart,visitAlertSql} from "@/lib/job-status/pre-visit";
import type {Query} from "@/lib/jobs/queries";

const sql=readFileSync(new URL("../db/migrations/"+N2_MIGRATION_ID,import.meta.url),"utf8");
const previous=readFileSync(new URL("../db/migrations/"+N2_PREVIOUS_MIGRATION,import.meta.url),"utf8");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const id="a".repeat(32),alias="b".repeat(32),ordinary="d".repeat(32),evidence="f".repeat(64);
test("074 candidate checksums are exact and recurring platform migrations cannot auto-apply it",()=>{
 assert.equal(sha(sql),N2_MIGRATION_SHA256);assert.equal(sha(previous),N2_PREVIOUS_SHA256);
 const scheduled=readFileSync(new URL("../src/lib/platform/parallel/migrate.ts",import.meta.url),"utf8");
 assert.ok(!scheduled.includes(N2_MIGRATION_ID));
 assert.match(sql,/oro\.n2_apply_approved/);
});
test("formal N2 074 is transactionally admitted and atomic stateless hold writer is scoped and idempotent",async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","063_schema_migration_ledger.sql"]});
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  // A fixture may register synthetic prerequisite metadata only inside its own
  // a2 database. No external DB is accessed by this test.
  const localApply=(register:boolean)=>runQueryTransaction(d.query,async q=>{
    await q("SET LOCAL oro.n2_apply_approved='1'");
    await q(sql);
    if(register)await q("SELECT platform.register_schema_migration($1,$2,'fixture','isolated rehearsal')",[N2_MIGRATION_ID,N2_MIGRATION_SHA256]);
  });
  await assert.rejects(d.query(sql),/explicit transactional admission/);
  await assert.rejects(localApply(true),/exact registered 073/);
  assert.deepEqual(await d.query("SELECT to_regclass('platform.job_source_authority') present"),[{present:null}]);
  const prior072=readFileSync(new URL("../db/migrations/072_a11b_formal_quote_pdf.sql",import.meta.url),"utf8");
  await d.query("SELECT platform.register_schema_migration('072_a11b_formal_quote_pdf.sql',$1,'fixture','isolated prerequisite only')",[sha(prior072)]);
  await d.query(previous);
  await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated prerequisite only')",[N2_PREVIOUS_MIGRATION,N2_PREVIOUS_SHA256]);
  await localApply(true);
  assert.equal(await n2FormalSchemaReady(d.query),true);
  assert.equal(await openN2Runtime(d.query,{PLATFORM_N2_AUTHORITY_REQUIRED:"1"}),null);
  assert.equal(await openN2AggregateRuntime(d.query,{PLATFORM_N2_AUTHORITY_REQUIRED:"1",PLATFORM_N2_AGGREGATES_ENABLED:"1"}),null);
  await assert.rejects(localApply(true),/already registered/);
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emporo','Fixture','Quoting','has_contact'),($2,'emoro','Fixture','Quoting','has_contact')",[id,ordinary]);
  const base={jobId:id,business:"emporo" as const,expectedRevision:0,to:"prepared" as const,evidenceSha256:evidence,approvalRef:"synthetic"};
  await transitionN2Authority(d.query,{...base,aliases:[alias]});
  await transitionN2Authority(d.query,{...base,to:"promoted",expectedRevision:1});
  const stateless:Query=async(sql,params)=>d.query(sql,params);
  const input={sourceJobId:alias,flow:"pre-visit" as const,eventIdentity:"fixture-only-visit-id",dueAt:"2026-12-30T13:00:00+11:00",mode:"fixture-rehearsal" as const};
  assert.equal((await recordN2FormalHoldEvidence(stateless,{...input,dryRun:true})).recorded,false);
  await assert.rejects(recordN2FormalHoldEvidence(stateless,{...input,mode:"working"}),/target refused/);
  assert.equal((await deskN2HoldReview(stateless,"emporo")).items.length,0);
  const result=await recordN2FormalHoldEvidence(stateless,input);assert.ok("key" in result);assert.equal(result.recorded,true);
  const again=await recordN2FormalHoldEvidence(stateless,input);assert.equal(again.recorded,false);assert.ok("key" in again);assert.equal(result.key,again.key);
  await assert.rejects(recordN2FormalHoldEvidence(stateless,{...input,sourceJobId:ordinary}),/atomic admission/);
  assert.equal((await deskN2HoldReview(stateless,"emporo")).items.length,1);
  // Exercise the actual scheduled entry using a stateless query wrapper:
  // a registered formal fixture must select the atomic writer, not the
  // connection-bound older rehearsal writer.
  let providerCalls=0;
  const scheduled:Query=async(sql,params)=>sql===visitAlertSql?[{visit_key:"formal-visit",job_id:alias,visit_date:"2026-12-30",visit_time:"12:00",scheduled_at:"",business:"emoro",address:"Fixture",status:"In Progress (Scheduled)",contact_state:"has_contact",tenants:"Fixture",alerted_start:""}] as never[]:d.query(sql,params);
  const pre=await runPreVisitAlerts({query:scheduled,env:{PLATFORM_N2_AUTHORITY_REQUIRED:"1",TELEGRAM_BOT_TOKEN:"synthetic",TELEGRAM_ALERT_CHAT_ID:"99"},now:new Date(melbourneStart("2026-12-30","12:00")!-3600000),send:async()=>{providerCalls++;throw Error("provider forbidden")},fixtureHoldCapture:true});
  assert.equal(pre.held,1);assert.equal(pre.sent,0);assert.equal(providerCalls,0);
  assert.equal((await deskN2HoldReview(stateless,"emporo")).items.length,2);
  await assert.rejects(d.query("TRUNCATE platform.job_source_automation_holds"),/immutable/);
  await assert.rejects(d.query("TRUNCATE platform.job_source_authority_audit"),/immutable/);
  const productionProbe:Query=async(sql,params)=>{
   const rows=await d.query<Record<string,unknown>>(sql,params);
   return (sql.includes("to_regclass('platform.job_source_authority')")?rows.map(r=>({...r,...N2_WORKING_TARGET,host:"192.0.2.1"})):rows) as never[];
  };
  assert.equal(await n2SchemaInstalled(productionProbe,{NODE_ENV:"production"}),true);
  await d.query("ALTER TABLE platform.job_source_automation_holds DISABLE TRIGGER n2_holds_no_truncate");
  assert.equal(await n2FormalSchemaReady(d.query),false);
  await assert.rejects(n2SchemaInstalled(productionProbe,{NODE_ENV:"production"}),/formal_schema_unverified/);
  await assert.rejects(recordN2FormalHoldEvidence(stateless,{...input,eventIdentity:"new"}),/exact schema not verified/);
  assert.equal((await deskN2HoldReview(stateless,"emporo")).items.length,2);
 }finally{await d.close()}
});
test("old branch and incomplete production identity cannot be treated as N2 absence",async()=>{
 const notWorking:Query=async()=>[{authority:false,aliases:false,audit:false,historical:false,ledger:true,holds:false,db:"neondb",branch:"not-the-working-branch",project:"fixture",endpoint:"fixture"}] as never[];
 await assert.rejects(n2SchemaInstalled(notWorking,{NODE_ENV:"production"}),/wrong_database_identity/);
 const missing:Query=async()=>[{authority:false,aliases:false,audit:false,historical:false,ledger:true,holds:false}] as never[];
 await assert.rejects(n2SchemaInstalled(missing,{NODE_ENV:"production"}),/database_identity_unverified/);
});

import {applyN2Authority074,expectedN2PriorLedger} from "@/lib/platform/cutover/n2-apply-074";
test("074 apply executor requires exact prior ledger, refuses working on loopback, and preserves 12 business tables",async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","046_notion_backup_outbox.sql","056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql"]});
 try{
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emporo','Fixture','Quoting','has_contact')",[id]);
  await assert.rejects(applyN2Authority074(d.query,{mode:"fixture-rehearsal"}),/prior_ledger_mismatch/);
  assert.deepEqual(await d.query("SELECT to_regclass('platform.job_source_authority') present"),[{present:null}]);
  for(const m of expectedN2PriorLedger())await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated rehearsal prerequisite')",[m.migration_id,m.checksum]);
  await d.query(previous);
  const stamp=new Date(),codeSha="a".repeat(40);
  const approved={approvalRef:"synthetic fixture",codeSha,notBefore:new Date(stamp.getTime()-60000).toISOString(),notAfter:new Date(stamp.getTime()+60000).toISOString(),backupVerifiedAt:stamp.toISOString(),backupCiphertextSha256:"b".repeat(64),fenceEvidenceSha256:"c".repeat(64)};
  await assert.rejects(applyN2Authority074(d.query,{mode:"working",approval:approved,observedCodeSha:codeSha}),/database_identity/);
  const result=await applyN2Authority074(d.query,{mode:"fixture-rehearsal"});
  assert.equal(result.protectedTables,12);assert.equal(result.ledgerCount,13);assert.equal(result.protectedUnchanged,true);assert.equal(result.emptyRegistry,true);
  assert.equal(await n2FormalSchemaReady(d.query),true);
  assert.deepEqual(await d.query("SELECT notion_id,title,status FROM platform.jobs"),[{notion_id:id,title:"Fixture",status:"Quoting"}]);
  await assert.rejects(applyN2Authority074(d.query,{mode:"fixture-rehearsal"}),/prior_ledger_mismatch/);
 }finally{await d.close()}
});
test("074 working executor defaults off before interacting with a database",async()=>{
 const query:Query=async()=>{throw Error("unexpected database interaction")};
 await assert.rejects(applyN2Authority074(query,{mode:"working"}),/approval_window_or_hash/);
});

test("Production enrolment requires separate verified runtime activation bound to exact code",async()=>{
 const {n2RuntimeActivationProved}=await import("@/lib/platform/cutover/n2-formal-schema");
 const code="a".repeat(40),proof={deploymentCodeSha:code,authorityEnabled:true as const,aggregatesEnabled:true as const,evidenceSha256:"b".repeat(64)};
 assert.equal(n2RuntimeActivationProved(undefined,code),false);
 assert.equal(n2RuntimeActivationProved(proof,code),true);
 assert.equal(n2RuntimeActivationProved({...proof,deploymentCodeSha:"c".repeat(40)},code),false);
 assert.equal(n2RuntimeActivationProved({...proof,aggregatesEnabled:false as never},code),false);
 assert.equal(n2RuntimeActivationProved({...proof,evidenceSha256:"bad"},code),false);
});
