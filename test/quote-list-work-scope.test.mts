import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import type {DocListRow} from "@/lib/jobs-app/doc-list";
import {classifyQuoteJobScopes,loadQuoteJobScopes,quoteRowsInWorkScope} from "@/lib/jobs-app/quote-list-work-scope";
import {openIsolatedPg} from "./isolated-pg";

const row=(id:string,jobId:string,business:"emoro"|"emporo"="emoro",kind:"quote"|"invoice"="quote"):DocListRow=>({
 id,jobId,business,kind,number:"SYNTHETIC_"+id,address:"Fixture address",title:"Fixture quote",
 status:"Quote Pending Approve",chip:"Pending approval",amountInc:"110.00",dueOn:"",createdAt:"",docId:"",pdfUrl:"",notionUrl:"",invoiceType:"",sent:false,paidAt:"",
});
const job=(notion_id:string,status:string|null,business:"emoro"|"emporo"="emoro",inactive=false)=>({notion_id,status,business,inactive});
test("only a verified unique same-company completed/closed/inactive job belongs to history",()=>{
 const rows=[row("open","job-a"),row("complete","job-b"),row("cancelled","job-c"),row("debt","job-d"),row("refund","job-e"),row("inactive","job-f"),row("missing","job-x"),row("blank","job-g"),row("wrongcompany","job-h"),row("ambiguous","abc-def"),row("otherbrand","job-h","emporo"),row("invoice","job-b","emoro","invoice")];
 const jobs=[job("job-a","Quoting"),job("job-b","Complete"),job("job-c","Cancelled"),job("job-d","Bad Debt"),job("job-e","Refund"),job("job-f","Quoting","emoro",true),job("job-g",""),job("job-h","Complete","emporo"),job("abc-def","Complete"),job("abcdef","Quoting")];
 const original=structuredClone(rows);
 const scoped=classifyQuoteJobScopes(rows,jobs);
 assert.deepEqual(scoped.map(r=>r.quoteJobScope),["current","history","history","history","history","history","unverified","unverified","unverified","unverified","history",undefined]);
 assert.deepEqual(rows,original);
 assert.deepEqual(quoteRowsInWorkScope(scoped,false,"").map(r=>r.id),["open","missing","blank","wrongcompany","ambiguous","invoice"]);
 assert.equal(quoteRowsInWorkScope(scoped,true,"").length,rows.length);
 assert.equal(quoteRowsInWorkScope(scoped,false,"SYNTHETIC_complete").length,rows.length);
 assert.equal(scoped[1]?.status,"Quote Pending Approve");
});
test("scope lookup failure never hides a quote",async()=>{
 const rows=[row("one","job-a"),row("two","job-b")];
 const output=await loadQuoteJobScopes(async()=>{throw Error("unavailable")},rows);
 assert.equal(quoteRowsInWorkScope(output,false,"").length,2);
 assert.deepEqual(output.map(r=>r.quoteJobScope),["unverified","unverified"]);
});
test("PostgreSQL exact normalized identities classify quotes without database mutations",async()=>{
 const db=await openIsolatedPg({lifecycle:false});
 try{
   await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
   await db.query("INSERT INTO platform.jobs(notion_id,business,contact_state,title,status,inactive) VALUES ('fixture-a','emoro','contact_pending','Synthetic active','Quoting',false),('fixture-b','emoro','contact_pending','Synthetic complete','Complete',false),('fixture-c','emporo','contact_pending','Synthetic other','Cancelled',false)");
   const before=await db.query("SELECT to_jsonb(j) AS j FROM platform.jobs j ORDER BY notion_id");
   const rows=[row("first","fixturea"),row("second","fixture-b"),row("cross","fixture-c"),row("right","fixture-c","emporo")];
   const classified=await loadQuoteJobScopes(db.query,rows);
   assert.deepEqual(classified.map(r=>r.quoteJobScope),["current","history","unverified","history"]);
   const after=await db.query("SELECT to_jsonb(j) AS j FROM platform.jobs j ORDER BY notion_id");
   assert.deepEqual(before,after);
 }finally{await db.close()}
});
test("desktop/mobile quote list uses same history toggle and search; historical quote hints are not downloaded automatically",()=>{
 const ui=readFileSync(new URL("../src/components/jobs/doc-list.tsx",import.meta.url),"utf8");
 const route=readFileSync(new URL("../src/app/jobs/api/docs/route.ts",import.meta.url),"utf8");
 assert.match(ui,/quoteRowsInWorkScope\(rows \?\? \[\], showHistory, query\)/);
 assert.equal((ui.match(/\{historyToggle\}/g)??[]).length,2);
 assert.match(ui,/Search includes history/);
 assert.match(ui,/Historical job/);
 assert.match(route,/currentOrdinary=scoped\.slice\(0,ordinary\.length\)\.filter\(row=>row\.quoteJobScope!=="history"\)/);
 assert.match(route,/if\(input.fill===true\)await applyLatestDocumentAmounts\(currentOrdinary,true\)/);
 assert.match(route,/remainingDocumentAmountReads\(currentOrdinary\)/);
});
