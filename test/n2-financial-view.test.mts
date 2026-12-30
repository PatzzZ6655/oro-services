import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {openN2FinancialScope,readN2QuoteList,readN2InvoiceList,assertN2LegacyFinancialChildWrite,assertN2LegacyFinancialJobWrite,openN2ChildFinancialScope} from "@/lib/platform/cutover/n2-financial-view";
import {loadN2DeskRegistry,validateN2DeskPromoted} from "@/lib/platform/cutover/n2-desk-source";
const job="a".repeat(32),alias="b".repeat(32),quote="c".repeat(32),invoice="d".repeat(32),ordinary="e".repeat(32),sha="f".repeat(64);
const env={PLATFORM_N2_AUTHORITY_REQUIRED:"1"};
const req={jobId:job,business:"emporo" as const,expectedRevision:0,to:"prepared" as const,evidenceSha256:sha,approvalRef:"synthetic"};
async function seed(){
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","046_notion_backup_outbox.sql","051_flourish_quotes.sql","057_online_quotations.sql"]});
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  await d.query(readFileSync(new URL("../db/drafts/n2-authority-candidate.sql",import.meta.url),"utf8"));
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at) VALUES($1,'emporo','Fixture','Quoting','has_contact','2026-11-20T00:00:00Z'),($2,'emoro','Fixture','Quoting','has_contact','2026-12-20T00:00:00Z')",[job,ordinary]);
  await transitionN2Authority(d.query,{...req,aliases:[alias]});
  await d.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,pricing_type,selected_option,quoted_amount_ex_gst,option_a_min,option_b_min) VALUES($1,'emporo','EMP_Q_FIXTURE',$2,'Quote Sent','two',NULL,NULL,17800,35800)",[quote,job]);
  await d.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,invoice_type,amount_ex_gst,issue_date,paid_date) VALUES($1,'emporo','EMP_INV_FIXTURE',$2,'Paid (Stage 1 Tax Invoice)','Stage 1',1250,'2026-11-01','')",[invoice,job]);
  for(const [n,k,id,label,external,url] of [[1,'quote',quote,'quote_doc','fixture-doc',null],[2,'quote',quote,'quote_pdf','fixture-pdf',null],[3,'quote',quote,'quote_url',null,'https://drive.google.com/file/d/fixture-pdf/view'],[4,'invoice',invoice,'stage_1_doc','fixture-invoice-doc',null],[5,'invoice',invoice,'stage_1_pdf','fixture-invoice-pdf',null],[6,'invoice',invoice,'stage_1_url',null,'https://drive.google.com/file/d/fixture-invoice-pdf/view']] as const) await d.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id,url) VALUES($1,'emporo',$2,$3,$4,$5,$6)",[String(n),k,id,label,external,url]);
  return d;
 }catch(e){await d.close();throw e}
}
test("registered financial view is canonical, preserves two options/null price and original pointers; no mutation path authorized",async()=>{
 const d=await seed();try{
  await assert.rejects(openN2FinancialScope({jobId:job,business:"emporo",query:d.query,env}),/prepared_or_held/);
  await transitionN2Authority(d.query,{...req,expectedRevision:1,to:"promoted"});
  const scope=await openN2FinancialScope({jobId:alias,business:"emporo",query:d.query,env});assert.ok(scope);assert.equal(scope.jobId,job);assert.equal(scope.revision,2);
  const rows=await readN2QuoteList(scope);assert.equal(rows.length,1);assert.equal(rows[0]?.docId,"fixture-doc");assert.equal(rows[0]?.pdfUrl,"https://drive.google.com/file/d/fixture-pdf/view");assert.equal(rows[0]?.amountEx,"");assert.equal(rows[0]?.optionAMin,"17800.00");assert.equal(rows[0]?.optionBMin,"35800.00");assert.equal(rows[0]?.selectedOption,"");assert.equal(rows[0]?.reviewRequired,true);
  const invoices=await readN2InvoiceList(scope);assert.equal(invoices.length,1);assert.equal(invoices[0]?.pdfId,"fixture-invoice-pdf");assert.equal(invoices[0]?.amountEx,"1250.00");assert.equal(invoices[0]?.amountInc,"");assert.equal(invoices[0]?.paidAt,"paid");assert.equal(invoices[0]?.reviewRequired,true);
  const direct=await openN2ChildFinancialScope({kind:"quote",pageId:quote,query:d.query,env});assert.equal(direct?.jobId,job);
  await assert.rejects(assertN2LegacyFinancialJobWrite({jobId:job,business:"emporo",query:d.query,env}),/requires_review/);
  await assert.rejects(assertN2LegacyFinancialChildWrite({kind:"invoice",pageId:invoice,query:d.query,env}),/requires_review/);
  await assert.rejects(openN2ChildFinancialScope({kind:"quote",pageId:quote,jobId:ordinary,query:d.query,env}),/child_job_mismatch/);
  await assert.rejects(openN2FinancialScope({jobId:job,business:"emoro",query:d.query,env}),/cross_business/);
  assert.equal(await openN2FinancialScope({jobId:ordinary,business:"emoro",query:d.query,env}),null);
  assert.equal((await d.query<{n:number}>("SELECT count(*)::int n FROM platform.documents"))[0]?.n,6);
 }finally{await d.close()}
});
test("N2 financial rows fail closed on wrong child brand, relationship or PDF pointer and unreconciled shadow; no fake empty",async()=>{
 const d=await seed();try{
  await transitionN2Authority(d.query,{...req,expectedRevision:1,to:"promoted"});
  const scope=(await openN2FinancialScope({jobId:job,business:"emporo",query:d.query,env}))!;
  await d.query("UPDATE platform.documents SET url='https://drive.google.com/file/d/other-fixture/view' WHERE id='3'");await assert.rejects(readN2QuoteList(scope),/conflicting_pdf_pointers/);
  await d.query("UPDATE platform.documents SET url='https://drive.google.com/file/d/fixture-pdf/view',business='emoro' WHERE id='3'");await assert.rejects(readN2QuoteList(scope),/document_brand/);await assert.rejects(validateN2DeskPromoted(d.query,await loadN2DeskRegistry(d.query,"emporo"),"emporo",env),/child_brand/);
  await d.query("UPDATE platform.documents SET business='emporo' WHERE id='3'");
  await d.query("UPDATE platform.quotes SET business='emoro' WHERE notion_id=$1",[quote]);await assert.rejects(readN2QuoteList(scope),/child_identity_or_brand/);
  await d.query("UPDATE platform.quotes SET business='emporo' WHERE notion_id=$1",[quote]);
  await d.query("INSERT INTO platform.contacts(notion_id,business,name,role) VALUES('wrong-fixture','emoro','Fixture','customer')");
  await d.query("UPDATE platform.quotes SET customer_id='wrong-fixture' WHERE notion_id=$1",[quote]);await assert.rejects(readN2QuoteList(scope),/child_relationship_brand/);await assert.rejects(validateN2DeskPromoted(d.query,await loadN2DeskRegistry(d.query,"emporo"),"emporo",env),/child_brand/);
  await d.query("UPDATE platform.quotes SET customer_id=NULL WHERE notion_id=$1",[quote]);
  await d.query("INSERT INTO platform.quote_links(org_id,legal_entity_id,business,quote_id,job_id,token_hash) VALUES('oro','emporo','emporo','EMP_Q_FIXTURE',$1,'fixture-token-hash')",[ordinary]);await assert.rejects(readN2QuoteList(scope),/unreconciled_financial_number_or_link/);
  await d.query("UPDATE platform.quote_links SET job_id=$1 WHERE token_hash='fixture-token-hash'",[job]);await assert.rejects(readN2QuoteList(scope),/unreconciled_billing_or_links/);
 }finally{await d.close()}
});

test("Fresh uncopied ordinary Notion quote/invoice positively verifies source and Job relation without blocking legacy; wrong or held parent refuses",async()=>{
 const d=await seed();try{
  await transitionN2Authority(d.query,{...req,expectedRevision:1,to:"promoted"});
  const {platformSources}=await import("@/lib/platform/catalog");
  const child="9".repeat(32);let parent=ordinary,brand:"emoro"|"emporo"="emoro",kind:"quote"|"invoice"="quote",hasMore=false,missing=false;
  const fetchImpl:typeof fetch=async(url)=>{
   const id=String(url).split("/").at(-1);
   if(id===child){if(missing)return new Response("{}",{status:404});return Response.json({id:child,parent:{data_source_id:platformSources[brand][kind==="quote"?"quotes":"invoices"]},properties:{Job:{relation:[{id:parent}],has_more:hasMore}}})}
   if(id===parent)return Response.json({id:parent,created_time:"2026-11-20T00:00:00Z",parent:{data_source_id:platformSources[brand].jobs}});
   throw Error("unexpected provider call");
  };
  const call=()=>openN2ChildFinancialScope({kind,pageId:child,query:d.query,env,fetchImpl,token:"synthetic"});
  assert.equal(await call(),null);kind="invoice";assert.equal(await call(),null);
  await assert.rejects(openN2ChildFinancialScope({kind,pageId:child,jobId:job,query:d.query,env,fetchImpl,token:"synthetic"}),/child_job_mismatch/);
  parent=job;brand="emporo";await assert.rejects(call(),/uncopied_registered_child/);
  parent=ordinary;brand="emoro";hasMore=true;await assert.rejects(call(),/unverified_legacy_child/);hasMore=false;missing=true;await assert.rejects(call(),/unverified_legacy_child/);
 }finally{await d.close()}
});
