import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import * as financial from "@/lib/platform/cutover/n2-financial-view";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
const job="a".repeat(32),quote="b".repeat(32),invoice="c".repeat(32),sha="d".repeat(64);
const env={PLATFORM_N2_AUTHORITY_REQUIRED:"1"};
test("authenticated quote/invoice endpoints return original historical PDF only and refuse all legacy mutations before provider access",async t=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","046_notion_backup_outbox.sql","051_flourish_quotes.sql","057_online_quotations.sql"]});
 const previous={allowed:process.env.JOBS_ALLOWED_EMAILS,secret:process.env.JOBS_SESSION_SECRET,webFetch:globalThis.fetch};
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  await d.query(readFileSync(new URL("../db/drafts/n2-authority-candidate.sql",import.meta.url),"utf8"));
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at) VALUES($1,'emporo','Fixture','Quoting','has_contact','2026-11-20T00:00:00Z')",[job]);
  const req={jobId:job,business:"emporo" as const,expectedRevision:0,to:"prepared" as const,evidenceSha256:sha,approvalRef:"synthetic"};
  await transitionN2Authority(d.query,req);await transitionN2Authority(d.query,{...req,expectedRevision:1,to:"promoted"});
  await d.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,pricing_type,quoted_amount_ex_gst) VALUES($1,'emporo','EMP_Q_FIXTURE',$2,'Quote Sent','two',NULL)",[quote,job]);
  await d.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,invoice_type) VALUES($1,'emporo','EMP_INV_FIXTURE',$2,'Draft','General')",[invoice,job]);
  await d.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('q','emporo','quote',$1,'quote_pdf','original-pdf'),('i','emporo','invoice',$2,'final_pdf','original-invoice')",[quote,invoice]);
  // Use the real financial implementation with the isolated query injected at
  // the route module seam. Real request authentication and handler bodies run.
  t.mock.module(new URL("../src/lib/platform/cutover/n2-financial-view.ts",import.meta.url).href,{namedExports:{...financial,openN2FinancialScope:(input:Parameters<typeof financial.openN2FinancialScope>[0])=>financial.openN2FinancialScope({...input,query:d.query,env})}});
  process.env.JOBS_ALLOWED_EMAILS="fixture@example.test";process.env.JOBS_SESSION_SECRET="synthetic-test-session-123456";
  const cookie=`${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("fixture@example.test"))}`;
  let providerCalls=0;globalThis.fetch=async()=>{providerCalls++;throw Error("provider not allowed")};
  const qr=await import("@/app/jobs/api/quote/route"),ir=await import("@/app/jobs/api/invoice/route");
  const request=(mode:string,business="emporo",authenticated=true)=>new Request("http://localhost:3000/jobs/api/financial",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000",...(authenticated?{cookie}:{})},body:JSON.stringify({jobId:job,business,mode,type:"general",number:"EMP_INV_FIXTURE",pageId:quote,confirm:true})});
  assert.equal((await qr.POST(request("quoteList","emporo",false))).status,401);
  const q=await qr.POST(request("quoteList"));assert.equal(q.status,200);const qbody=await q.json();assert.equal(qbody.reviewRequired,true);assert.equal(qbody.createEnabled,false);assert.equal(qbody.quotes[0]?.pdfUrl,"https://drive.google.com/file/d/original-pdf/view");assert.equal(qbody.quotes[0]?.amountEx,"");
  const inv=await ir.POST(request("invoiceList"));assert.equal(inv.status,200);const ibody=await inv.json();assert.equal(ibody.reviewRequired,true);assert.equal(ibody.live,false);assert.equal(ibody.invoices[0]?.pdfUrl,"https://drive.google.com/file/d/original-invoice/view");
  for(const mode of ["quoteCreate","quoteSend","quoteRefresh","quoteApproval","quoteDecision","quoteVariation"])assert.equal((await qr.POST(request(mode))).status,409);
  for(const mode of ["invoiceCreate","invoiceSend","invoiceRefresh","invoicePaid","invoiceUndoPaid","invoiceReminderSend"])assert.equal((await ir.POST(request(mode))).status,409);
  assert.equal((await qr.POST(request("quoteList","emoro"))).status,503);assert.equal(providerCalls,0);
  assert.deepEqual(await d.query("SELECT status FROM platform.quotes WHERE notion_id=$1",[quote]),[{status:"Quote Sent"}]);assert.deepEqual(await d.query("SELECT status FROM platform.invoices WHERE notion_id=$1",[invoice]),[{status:"Draft"}]);
 }finally{globalThis.fetch=previous.webFetch;if(previous.allowed===undefined)delete process.env.JOBS_ALLOWED_EMAILS;else process.env.JOBS_ALLOWED_EMAILS=previous.allowed;if(previous.secret===undefined)delete process.env.JOBS_SESSION_SECRET;else process.env.JOBS_SESSION_SECRET=previous.secret;await d.close()}
});
