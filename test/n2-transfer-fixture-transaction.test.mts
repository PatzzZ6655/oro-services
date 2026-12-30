import assert from "node:assert/strict";
import test from "node:test";
import {openIsolatedPg,type IsolatedPg} from "./isolated-pg";
import {n2RequiredDependencies,prepareN2Transfer,type TransferEvidence} from "@/lib/platform/cutover/n2-transfer-proof";
import {readN2FormalTransferPreflight} from "@/lib/platform/cutover/n2-transfer-snapshot";
import {applyN2Authority074,expectedN2PriorLedger} from "@/lib/platform/cutover/n2-apply-074";
import {N2_PREVIOUS_MIGRATION} from "@/lib/platform/cutover/n2-formal-schema";
import {applyN2FormalTransferPair} from "@/lib/platform/cutover/n2-formal-transfer-apply";
import {prepareN2FormalTransferPair,n2ContactPayloadSha256,type N2VerifiedContactPayload,type N2FormalTransferItem} from "@/lib/platform/cutover/n2-formal-transfer-proof";
import {readFileSync} from "node:fs";
import {readN2FixtureSnapshot,rehearseN2TransferPair} from "@/lib/platform/cutover/n2-transfer-fixture-transaction";
const id=(n:number)=>n.toString(16).padStart(32,"0"),h=(n:number)=>n.toString(16).padStart(64,"0");
const now="2026-12-30T01:10:00Z";
const customer={id:id(4),role:"customer" as const,name:"Synthetic customer",email:null,phone:null};const contact={id:id(5),role:"tenant" as const,name:"Synthetic contact",email:null,phone:null};
async function setup(formal=false){const d=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","013_platform_job_edits.sql","021_platform_status_edits.sql","023_visit_alerts.sql","040_parent_job.sql","046_notion_backup_outbox.sql","053_job_contacts_note.sql",...(formal?["056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql"]:[])]});try{
 const q=d.query;
 if(formal){
   await q("ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS office_address text; ALTER TABLE platform.email_outbox ADD COLUMN IF NOT EXISTS logical_send_key text NOT NULL DEFAULT ''");
   await q("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
   for(const m of expectedN2PriorLedger())await q("SELECT platform.register_schema_migration($1,$2,'fixture','isolated prerequisite')",[m.migration_id,m.checksum]);
   await q(readFileSync(new URL("../db/migrations/"+N2_PREVIOUS_MIGRATION,import.meta.url),"utf8"));
   await applyN2Authority074(q,{mode:"fixture-rehearsal"});
 }
 // Synthetic empty dependency relations only in new local fixture, not in live schema.
 const shape:Record<string,string>={
  quote_links:"id text,job_id text,quote_id text,snapshot_json jsonb",
  booking_cards:"id text,job_id text",booking_reschedule_requests:"booking_card_id text",
  quote_acceptance_audit:"quote_link_id text",quote_formal_pdfs:"quote_link_id text",quote_otp_challenges:"quote_link_id text",
  vouchers:"job_id text,redeemed_job_id text",flourish_quotes:"job_id text,quote_number text,doc_id text",
  workbench_evidence_events:"matched_job_id text,payload_json jsonb",workbench_calendar_events:"event_id text,payload_json jsonb",
  workbench_review_items:"job_id text,payload_json jsonb",workbench_a12_state:"jobs_json jsonb,activity_json jsonb,health_json jsonb",workbench_slack_parity:"result_json jsonb",
  email_outbox:"id uuid,job_id text,invoice_id text,payload jsonb,logical_send_key text",
  invoice_versions:"job_id text,number text",invoice_gmail_session_fixture:"job_id text,notion_id text,invoice_number text",
  invoice_published_pdf:"invoice_id text,invoice_number text",invoice_send_approval:"invoice_id text,root_invoice_id text,notion_id text,invoice_number text,family_key text",
  invoice_send_family_barrier:"invoice_id text,root_invoice_id text,invoice_number text,family_key text,outbox_id uuid",
  invoice_gmail_send_attempt_ledger:"family_key text,outbox_id uuid",invoice_gmail_void_audit:"family_key text,outbox_id uuid,invoice_number text",
  email_send_attempt_ledger:"outbox_id uuid,logical_send_key text",email_send_revision_auth:"consumed_by_outbox_id uuid,logical_send_key text",
  invoice_lifecycle_backfill_audit:"notion_id text",invoice_lifecycle_review:"notion_id text"
 };
 await q("ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS superseded_by_invoice_id text");
 for(const k of n2RequiredDependencies){if(["parent_jobs","other_documents","invoice_supersessions"].includes(k))continue;const present=await q<{exists:boolean}>("SELECT to_regclass($1) IS NOT NULL AS exists",["platform."+k]);if(present[0]?.exists)continue;await q(`CREATE TABLE platform.${k} (${shape[k]??"job_id text"})`);}
 for(const n of [3,6,13,16])await q(`INSERT INTO platform.properties(notion_id,business,address) VALUES($1,$2,'synthetic address')`,[id(n),n===3||n===13?"emporo":"emoro"]);
 await q("INSERT INTO platform.contacts(notion_id,business,name,role) VALUES($1,'emoro','Synthetic shared customer','customer')",[id(7)]);
 for(const [n,property,qp,quote] of [[1,3,6,2],[11,13,16,12],[21,6,6,22]]){await q("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,property_id,customer_id) VALUES($1,'emoro','Synthetic job','Quoting','has_contact',$2,$3)",[id(n),id(property),id(7)]);await q("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,property_id,customer_id,status,quoted_amount_ex_gst) VALUES($1,'emoro',$2,$3,$4,$5,'Quote Pending Approve',NULL)",[id(quote),`EMP_Q_TEST_${n}`,id(n),id(qp),id(7)]);await q("INSERT INTO platform.job_contacts(job_id,contact_id,role) VALUES($1,$2,'customer')",[id(n),id(7)]);for(const l of ["quote_doc","quote_pdf","quote_url"])await q("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES($1,'emporo','quote',$2,$3,'synthetic')",[`${quote}:${l}`,id(quote),l]);}
 if(formal)await q("UPDATE platform.quotes SET quoted_amount_ex_gst=1234.56,selected_option='A' WHERE notion_id=$1",[id(12)]);
 await q("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,customer_id) VALUES($1,'emoro','EMB_INV_TEST',$2,$3)",[id(23),id(21),id(7)]);
 await q("UPDATE platform.jobs SET google_calendar_event_id='fixture-historic-event' WHERE notion_id=$1",[id(11)]);
 await q("INSERT INTO platform.missed_step_alerts(job_id,kind,alerted_on) VALUES($1,'synthetic','2026-11-20')",[id(11)]);
 const make=async(n:number,property:number,qp:number,quote:number)=>{const x=formal?await readN2FormalTransferPreflight(q,id(n),id(quote),"fixture-rehearsal"):await readN2FixtureSnapshot(q,id(n),id(quote));const data:TransferEvidence={source:{business:"emporo",jobId:id(n),quoteId:id(quote),jobPropertyId:id(property),quotePropertyId:id(property),customerId:id(4),contactId:id(5),contactRole:"tenant",jobStatus:"Quoting",quoteStatus:"Quote Pending Approve"},current:{jobId:id(n),quoteId:id(quote),business:"emoro",quoteBusiness:"emoro",propertyId:id(property),propertyBrand:"emporo",quotePropertyId:id(qp),quotePropertyBrand:"emoro",customerId:id(7),customerBrand:"emoro",quoteCustomerId:id(7),quoteCustomerBrand:"emoro",contacts:[{id:id(7),business:"emoro",role:"customer"}],jobStatus:"Quoting",quoteStatus:"Quote Pending Approve",quoteNumber:`EMP_Q_TEST_${n}`,quoteAmount:x.quote.data.quoted_amount_ex_gst===null?null:String(x.quote.data.quoted_amount_ex_gst),selectedOption:x.quote.data.selected_option===null?null:String(x.quote.data.selected_option),calendarId:n===11?"fixture-historic-event":null,documents:x.docs as TransferEvidence["current"]["documents"],jobRowHash:x.job.digest,quoteRowHash:x.quote.digest,dependencyDigest:x.dependencyDigest,dependencies:Object.fromEntries(Object.entries(x.deps).map(([k,v])=>[k,v.n]))},verifiedContacts:{customerId:id(4),customerBusiness:"emporo",customerRole:"customer",contactId:id(5),contactBusiness:"emporo",contactRole:"tenant",customerLinkedJobIds:[id(1),id(11)],contactLinkedJobIds:[id(1),id(11)],customerExists:false,contactExists:false,sourceSnapshotHash:h(7)},pdf:{brand:"emporo",sha256:h(8),numberMatches:true},calendar:n===11?{id:"fixture-historic-event",sourceId:"fixture-historic-event",targetId:"fixture-historic-event",actualBrand:"emoro",confirmed:true,start:"2026-11-20T09:00:00+11:00",end:"2026-11-20T10:00:00+11:00",attendees:0}:null,observedAt:"2026-12-30T01:05:00Z"};return {evidence:data,approvedDigest:prepareN2Transfer(data,now).digest}};
 const a=await make(1,3,6,2),b=await make(11,13,16,12);const input={items:[a,b] as [typeof a,typeof b],customer,contact,now};return {d,input};
 }catch(e){await d.close();throw e}}
test("N2 isolated real PostgreSQL transfer is atomic, preserves unrelated invoice, original customer, docs and historic alerts",async()=>{const {d,input}=await setup();try{const result=await rehearseN2TransferPair(d.query,input);assert.deepEqual(result,{jobs:2,quotes:2,newContacts:2,fixtureOnly:true});const rows=await d.query<{business:string;customer_id:string;property_id:string}>("SELECT business,customer_id,property_id FROM platform.quotes ORDER BY notion_id");assert.deepEqual(rows,[{business:"emporo",customer_id:id(4),property_id:id(3)},{business:"emporo",customer_id:id(4),property_id:id(13)},{business:"emoro",customer_id:id(7),property_id:id(6)}]);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.invoices WHERE customer_id=$1 AND business='emoro'",[id(7)]))[0]?.n,1);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_edits WHERE action='n2-fixture-transfer'"))[0]?.n,2);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.missed_step_alerts"))[0]?.n,1);assert.equal((await d.query<{google_calendar_event_id:string}>("SELECT google_calendar_event_id FROM platform.jobs WHERE notion_id=$1",[id(11)]))[0]?.google_calendar_event_id,"fixture-historic-event");}finally{await d.close()}});
test("N2 isolated drift in second job aborts entire pair and keeps contacts and quotes untouched",async()=>{const {d,input}=await setup();try{await d.query("UPDATE platform.quotes SET note='changed' WHERE notion_id=$1",[id(12)]);await assert.rejects(rehearseN2TransferPair(d.query,input),/snapshot_changed/);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.contacts WHERE business='emporo'"))[0]?.n,0);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.jobs WHERE business='emporo'"))[0]?.n,0);}finally{await d.close()}});
test("N2 isolated audit failure rolls back both entities and copied contacts",async()=>{const {d,input}=await setup();try{await d.query("ALTER TABLE platform.job_edits ADD CHECK(action <> 'n2-fixture-transfer')");await assert.rejects(rehearseN2TransferPair(d.query,input),/check constraint/);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.contacts WHERE business='emporo'"))[0]?.n,0);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.quotes WHERE business='emporo'"))[0]?.n,0);}finally{await d.close()}});

const lateDependencies:[string,string,unknown[]][]=[
 ["redeemed voucher","INSERT INTO platform.vouchers(job_id,redeemed_job_id) VALUES($1,$2)",[id(21),id(1)]],
 ["quote link by quote number","INSERT INTO platform.quote_links(id,job_id,quote_id) VALUES('new',$1,'EMP_Q_TEST_1')",[id(21)]],
 ["workbench match","INSERT INTO platform.workbench_evidence_events(matched_job_id,payload_json) VALUES($1,'{}')",[id(1)]],
 ["calendar exact historical event","INSERT INTO platform.workbench_calendar_events(event_id,payload_json) VALUES('fixture-historic-event','{}')",[]],
 ["mislinked flourish document","INSERT INTO platform.flourish_quotes(job_id,doc_id) VALUES($1,'synthetic')",[id(21)]],
 ["workbench calendar JSON","INSERT INTO platform.workbench_calendar_events(payload_json) VALUES($1::jsonb)",[JSON.stringify({jobId:id(1)})]],
 ["workbench stored job JSON","INSERT INTO platform.workbench_a12_state(jobs_json) VALUES($1::jsonb)",[JSON.stringify([{id:id(1)}])]],
 ["backup JSON","INSERT INTO platform.notion_backup_outbox(kind,business,notion_id,idempotency_key,payload) VALUES('job','emoro',$1,'synthetic-backup',$2::jsonb)",[id(21),JSON.stringify({jobId:id(1)})]],
 ["invoice approval root reference","INSERT INTO platform.invoice_send_approval(root_invoice_id) VALUES($1)",[id(1)]],
 ["wrong document parent reference","INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('synthetic-wrong','emoro','invoice',$1,'general_doc','synthetic')",[id(1)]],
 ["unreviewed table identity","CREATE TABLE platform.unreviewed_new_relation(matched_job_id text)",[]],
];
for(const [label,sql,params] of lateDependencies)test("N2 late dependency aborts whole pair: "+label,async()=>{const {d,input}=await setup();try{await d.query(sql,params);await assert.rejects(rehearseN2TransferPair(d.query,input),/snapshot_changed|unreviewed_identity_relation/);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.jobs WHERE business='emporo'"))[0]?.n,0);assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.contacts WHERE business='emporo'"))[0]?.n,0);}finally{await d.close()}});

const formalCustomer:N2VerifiedContactPayload={...customer,business:"emporo",company:"Synthetic Agency",officeAddress:"Synthetic office",notionCreatedAt:"2026-11-01T00:00:00Z"};
const formalContact:N2VerifiedContactPayload={...contact,business:"emporo",company:null,officeAddress:null,notionCreatedAt:"2026-11-01T10:15:00Z"};
function formalInput(input:Awaited<ReturnType<typeof setup>>["input"]){
 const items=input.items.map(i=>({evidence:i.evidence,sourceCustomerPayloadSha256:n2ContactPayloadSha256(formalCustomer),sourceContactPayloadSha256:n2ContactPayloadSha256(formalContact)})) as [N2FormalTransferItem,N2FormalTransferItem];
 return {items,customer:formalCustomer,contact:formalContact,now};
}
test("formal registered N2 preflight and paired transfer use full contact proof and retain original PDFs/calendar",async()=>{
 const {d,input}=await setup(true);try{
  const f=formalInput(input);
  const prepared=prepareN2FormalTransferPair(f);assert.ok(prepared.requiresIndependentApproval);
  assert.throws(()=>prepareN2FormalTransferPair({...f,customer:{...formalCustomer,officeAddress:"unapproved"}}),/source_contact_payload_mismatch/);
  assert.throws(()=>prepareN2FormalTransferPair({...f,contact:{...formalContact,phone:"unapproved"}}),/source_contact_payload_mismatch/);
  await assert.rejects(readN2FormalTransferPreflight(d.query,id(1),id(2),"working"),/formal_target_refused/);
  const result=await applyN2FormalTransferPair(d.query,{...f,observedNow:now,mode:"fixture-rehearsal"});
  assert.equal(result.promoted,2);assert.equal(result.pairDigest,prepared.digest);assert.equal(result.externalWrites,0);
  assert.deepEqual(await d.query("SELECT notion_id,business,company,office_address FROM platform.contacts ORDER BY notion_id"),[
    {notion_id:id(4),business:"emporo",company:"Synthetic Agency",office_address:"Synthetic office"},
    {notion_id:id(5),business:"emporo",company:null,office_address:null},
    {notion_id:id(7),business:"emoro",company:null,office_address:null}]);
  assert.deepEqual(await d.query("SELECT notion_id,business,quoted_amount_ex_gst::text amount,selected_option FROM platform.quotes ORDER BY notion_id"),[
    {notion_id:id(2),business:"emporo",amount:null,selected_option:null},{notion_id:id(12),business:"emporo",amount:"1234.56",selected_option:"A"},{notion_id:id(22),business:"emoro",amount:null,selected_option:null}]);
  assert.deepEqual(await d.query("SELECT job_id,business,phase,revision FROM platform.job_source_authority ORDER BY job_id"),[{job_id:id(1),business:"emporo",phase:"promoted",revision:2},{job_id:id(11),business:"emporo",phase:"promoted",revision:2}]);
  assert.deepEqual(await d.query("SELECT job_id,original_business,current_business,event_id FROM platform.job_calendar_historical_holds"),[{job_id:id(11),original_business:"emoro",current_business:"emporo",event_id:"fixture-historic-event"}]);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority_audit"))[0]?.n,4);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.documents"))[0]?.n,9);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.invoices WHERE customer_id=$1 AND business='emoro'",[id(7)]))[0]?.n,1);
  await assert.rejects(applyN2FormalTransferPair(d.query,{...f,observedNow:now,mode:"fixture-rehearsal"}),/snapshot_or_registry_changed/);
 }finally{await d.close()}
});
test("formal pair aborts both when second-job evidence or audit work changes",async()=>{
 const {d,input}=await setup(true);try{
  const f=formalInput(input);
  await d.query("UPDATE platform.quotes SET note='drift' WHERE notion_id=$1",[id(12)]);
  await assert.rejects(applyN2FormalTransferPair(d.query,{...f,observedNow:now,mode:"fixture-rehearsal"}),/snapshot_or_registry_changed/);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.contacts WHERE business='emporo'"))[0]?.n,0);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority"))[0]?.n,0);
 }finally{await d.close()}
});
test("formal late audit failure rolls back both source corrections and authority histories",async()=>{
 const {d,input}=await setup(true);try{
  await d.query("ALTER TABLE platform.job_edits ADD CHECK(action <> 'n2-formal-transfer')");
  await assert.rejects(applyN2FormalTransferPair(d.query,{...formalInput(input),observedNow:now,mode:"fixture-rehearsal"}),/check constraint/);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.contacts WHERE business='emporo'"))[0]?.n,0);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.jobs WHERE business='emporo'"))[0]?.n,0);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority"))[0]?.n,0);
 }finally{await d.close()}
});

import {buildN2PilotEvidence,enrollN2Pilot,prepareN2PilotEvidence,type N2PilotSource} from "@/lib/platform/cutover/n2-formal-pilot";
async function makePilot(d:IsolatedPg){
 const q=d.query;
 await q("INSERT INTO platform.properties(notion_id,business,address) VALUES($1,'emporo','Synthetic pilot')",[id(43)]);
 await q("INSERT INTO platform.contacts(notion_id,business,name,role) VALUES($1,'emporo','Synthetic pilot customer','customer'),($2,'emporo','Synthetic pilot tenant','tenant')",[id(40),id(41)]);
 await q("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,property_id,customer_id) VALUES($1,'emporo','Synthetic pilot','Quoting','has_contact',$2,$3)",[id(44),id(43),id(40)]);
 await q("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,property_id,customer_id,status,quoted_amount_ex_gst) VALUES($1,'emporo','EMP_Q_PILOT',$2,$3,$4,'Quote Pending Approve',NULL)",[id(45),id(44),id(43),id(40)]);
 await q("INSERT INTO platform.job_contacts(job_id,contact_id,role) VALUES($1,$2,'customer'),($1,$3,'tenant')",[id(44),id(40),id(41)]);
 for(const l of ["quote_doc","quote_pdf","quote_url"])await q("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES($1,'emporo','quote',$2,$3,$4)",["synthetic-pilot-"+l,id(45),l,"synthetic-pilot-pointer-"+l]);
 const snapshot=await readN2FormalTransferPreflight(q,id(44),id(45),"fixture-rehearsal");
 const source:N2PilotSource={jobId:id(44),quoteId:id(45),business:"emporo",propertyId:id(43),customerId:id(40),contacts:[{id:id(40),role:"customer"},{id:id(41),role:"tenant"}],jobStatus:"Quoting",quoteStatus:"Quote Pending Approve",quoteNumber:"EMP_Q_PILOT",calendarId:null,documents:snapshot.docs as N2PilotSource["documents"],sourceEvidenceSha256:h(21),pdfSha256:h(22),pdfNumberMatches:true};
 return {source,snapshot};
}
test("formal pilot enrolls an already-owned Emporo job without changing a single functional source row",async()=>{
 const {d}=await setup(true);try{
  const {source,snapshot}=await makePilot(d);
  const evidence=await buildN2PilotEvidence(d.query,source,"fixture-rehearsal","2026-12-30T01:05:00Z");
  const plan=prepareN2PilotEvidence(evidence,now);
  const result=await enrollN2Pilot(d.query,{evidence,mode:"fixture-rehearsal",fixtureNow:now});
  assert.equal(result.pilotDigest,plan.digest);assert.equal(result.sourceRowsChanged,0);assert.equal(result.promoted,1);
  const after=await readN2FormalTransferPreflight(d.query,id(44),id(45),"fixture-rehearsal");
  assert.equal(after.job.digest,snapshot.job.digest);assert.equal(after.quote.digest,snapshot.quote.digest);assert.deepEqual(after.docs,snapshot.docs);
  assert.deepEqual(await d.query("SELECT job_id,business,phase,revision FROM platform.job_source_authority"),[{job_id:id(44),business:"emporo",phase:"promoted",revision:2}]);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority_audit"))[0]?.n,2);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_edits"))[0]?.n,0);
  assert.deepEqual(await d.query("SELECT quoted_amount_ex_gst,option_a_min,option_b_min,selected_option FROM platform.quotes WHERE notion_id=$1",[id(45)]),[{quoted_amount_ex_gst:null,option_a_min:null,option_b_min:null,selected_option:null}]);
  await assert.rejects(enrollN2Pilot(d.query,{evidence,mode:"fixture-rehearsal",fixtureNow:now}),/evidence_or_registry_changed/);
 }finally{await d.close()}
});
test("pilot rejects source mismatch and rolls back initial registry if audit fails",async()=>{
 const {d}=await setup(true);try{
  const {source}=await makePilot(d);
  await assert.rejects(buildN2PilotEvidence(d.query,{...source,quoteNumber:"EMP_Q_CHANGED"},"fixture-rehearsal",now),/stored_pilot_ownership/);
  const evidence=await buildN2PilotEvidence(d.query,source,"fixture-rehearsal","2026-12-30T01:05:00Z");
  await d.query("ALTER TABLE platform.job_source_authority_audit ADD CHECK(to_phase<>'promoted')");
  await assert.rejects(enrollN2Pilot(d.query,{evidence,mode:"fixture-rehearsal",fixtureNow:now}),/check constraint/);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority"))[0]?.n,0);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.job_source_authority_audit"))[0]?.n,0);
 }finally{await d.close()}
});
