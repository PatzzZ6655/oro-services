import assert from "node:assert/strict";
import test from "node:test";
import {invoiceProgress,quoteProgress} from "@/lib/jobs-app/financial-progress";
import {jobsToDo,jobNextView,jobStepLinks} from "@/lib/jobs-app/next-step";
import {readFileSync} from "node:fs";
import {todoLeaveLabel} from "@/lib/job-action-hints";

test("a quote capability does not change progress, unresolved variation or multiple distinct quotes require review",()=>{
 assert.equal(quoteProgress("Quoting",[]),"none");
 assert.equal(quoteProgress("Quoting",[{status:"Quote Created"}]),"draft");
 assert.equal(quoteProgress("Awaiting Approval",[{status:"Quote Pending Approve"}]),"sent");
 assert.equal(quoteProgress("Quote (Approved)",[{status:"accepted",decisionStatus:"Quote Approved_Webhook"}]),"accepted");
 assert.equal(quoteProgress("Variation 1",[{status:"accepted"}]),"review");
 assert.equal(quoteProgress("Quoting",[{status:"accepted"},{status:"sent"}]),"review");
 assert.equal(quoteProgress("Quoting",[{status:"sent",decisionStatus:"Draft"}]),"review");
 assert.equal(quoteProgress("Quoting",[{status:"unapproved"}]),"review");
 assert.equal(quoteProgress("Quoting",[{status:"void",decisionStatus:"accepted"}]),"review");
});
const receipt=(invoiceNumber:string,invoiceType:string)=>({invoiceNumber,invoiceType,paidAt:"2027-01-01",sent:true});
test("stage receipts do not imply final payment, outstanding invoice wins, and conflicting records require review",()=>{
 const deposit=receipt("FIXTURE_D","deposit");
 const stage=receipt("FIXTURE_S1","Stage 1");
 const final=receipt("FIXTURE_F","Final");
 assert.equal(invoiceProgress([deposit]),"partial");
 assert.equal(invoiceProgress([deposit,stage]),"partial");
 assert.equal(invoiceProgress([deposit,{invoiceNumber:"FIXTURE_F",invoiceType:"Final",sent:true}]),"sent");
 assert.equal(invoiceProgress([deposit,{invoiceNumber:"FIXTURE_F",invoiceType:"Final"}]),"draft");
 assert.equal(invoiceProgress([deposit,stage,final]),"paid");
 assert.equal(invoiceProgress([{...final,documentStatus:"void"}]),"review");
 assert.equal(invoiceProgress([deposit,{...final,status:"Refund"}]),"partial");
 assert.equal(invoiceProgress([deposit,{...final,paymentStatus:"partial"}]),"review");
 assert.equal(invoiceProgress([deposit,{...deposit}]),"review");
 assert.equal(invoiceProgress([{...deposit,invoiceType:"general"}]),"review");
 assert.equal(invoiceProgress([receipt("FIXTURE_G","")]),"paid");
});
test("ambiguous variation and stage payments are review guidance, no guessed actionable completion",()=>{
 const links=jobStepLinks({jobId:"a".repeat(32),business:"emoro"});
 const variation=jobNextView({status:"Variation 1",quoteState:"review"},links);
 assert.equal(variation.action,null);assert.match(variation.notice??"",/quotation or variation/);
 const stage=jobNextView({status:"Invoicing (Stage 1)_received",invoiceState:"partial"},links);
 assert.equal(stage.action,null);assert.match(stage.notice??"",/stage receipt/);
 const hold=jobNextView({status:"Awaiting Approval",quoteState:"sent"},links);
 assert.equal(hold.action,null);
 const newJob=jobNextView({status:"New Work Order",invoiceState:"none"},links);
 assert.equal(newJob.action?.id,"intro");
});
test("production quote history reads fail closed rather than describing a failed query as an empty list",()=>{
 const q=readFileSync(new URL("../src/app/jobs/api/quote/route.ts",import.meta.url),"utf8");
 const d=readFileSync(new URL("../src/lib/jobs-app/quote-doc.ts",import.meta.url),"utf8");
 assert.match(q,/if\(strict\)return jobsJson\(\{ok:false,mode:"quoteList"/);
 assert.match(q,/listSimpleQuotes\(opened.query, jobId,business\)/);
 assert.match(q,/listQuoteShadowLinks\(opened.query, jobId,business\)/);
 assert.match(q,/listFlourishQuotes\(opened.query, jobId,business,strict\)/);
 assert.match(d,/Owned quote database identity unavailable/);
 assert.match(d,/if\(strict\)throw error/);
});

test("invalid or conflicting receipts and duplicate inactive numbers are not completion",()=>{
 const final=receipt("FIXTURE_F","Final");
 assert.equal(invoiceProgress([{...final,status:"Sent (Final Tax Invoice)"}]),"review");
 assert.equal(invoiceProgress([{...final,paidAt:"paid"}]),"review");
 assert.equal(invoiceProgress([{invoiceNumber:"FIXTURE_F",status:"Paid (Final)"}]),"review");
 assert.equal(invoiceProgress([final,{...final,documentStatus:"void"}]),"review");
 assert.equal(invoiceProgress([receipt("FIXTURE_D","Deposit"),{...final,status:"Paid (Final)",documentStatus:"void"}]),"review");
});
test("finished or invoicing work never recommends a new intro or departure from missing historical steps",()=>{
 const links=jobStepLinks({jobId:"a".repeat(32),business:"emoro"});
 for(const invoiceState of ["draft","sent","paid","partial","review"] as const){
  const view=jobNextView({status:"Mark as Job Finish",invoiceState,invoiceReady:true},links);
  assert.equal(view.action,null);
  assert.ok(view.notice);
 }
 const noInvoice=jobNextView({status:"Mark as Job Finish",invoiceState:"none",invoiceReady:true},links);
 assert.equal(noInvoice.action?.id,"invoice");
 const live=jobNextView({status:"Mark as Job Finish",invoiceState:"partial",openDeparture:true,visitDepartedAt:"2027-01-01"},links);
 assert.equal(live.action?.id,"leave");
});

test("strict workbench reads all financial records and projects the same conservative states",async()=>{
 const {readPlatformWorkbench}=await import("@/lib/platform/workbench/connectors/platform-reader");
 const {workbenchNextStepLabel}=await import("@/lib/platform/workbench/job-facade");
 const fixture={notion_id:"a".repeat(32),business:"emoro",status:"Invoicing (final)",address:"Example Rd",
  quote_rows:[{quoteId:"FIXTURE_Q1",status:"Quote Approved_Webhook"},{quoteId:"FIXTURE_Q2",status:"Quote Pending Approve"}],
  invoice_rows:[{invoiceNumber:"FIXTURE_D",invoiceType:"deposit",status:"Paid (Deposit)",paidDate:"2026-12-01"},
    {invoiceNumber:"FIXTURE_F",invoiceType:"final",status:"Sent (Final Tax Invoice)",paidDate:null}]};
 let financialRead=false;
 const query:import("@/lib/jobs/queries").Query=async(sql)=>{
  if(/to_regclass/i.test(sql))return [{exists:true}] as never[];
  if(/SELECT j\.notion_id, j\.business/.test(sql)){
   assert.match(sql,/jsonb_agg/);assert.match(sql,/q\.business=j\.business/);assert.match(sql,/i\.business=j\.business/);
   financialRead=true;return [fixture] as never[];
  }
  return [];
 };
 const result=await readPlatformWorkbench({strict:true,query});
 assert.equal(result.mode,"live");assert.ok(financialRead);
 assert.equal(result.jobs[0]?.invoiceState,"sent");
 assert.equal(result.jobs[0]?.quoteState,"review");
 assert.equal(workbenchNextStepLabel(result.jobs[0]!),"Review outstanding payment");
});

test("Today variation guidance requires document review even when quote records are not loaded",()=>{
 const job={jobId:"a".repeat(32),business:"emoro",status:"Variation 1",address:"Example Rd",tenant:"Fixture",createdAt:"2027-01-01T00:00:00Z",scheduled:"2027-01-01T00:00:00Z"};
 const links=jobStepLinks({jobId:job.jobId,business:job.business});
 assert.equal(jobNextView(job,links).action,null);
 assert.equal(jobsToDo([job],()=>links,new Date("2027-01-01T06:00:00Z"))[0]?.label,"Review quotation or variation");
 assert.equal(jobsToDo([{...job,openDeparture:true}],()=>links,new Date("2027-01-01T06:00:00Z"))[0]?.label,todoLeaveLabel);
});
