import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg} from "./isolated-pg";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import * as billing from "@/lib/platform/billing/quote-store";
import {testBranchId} from "@/lib/platform/automations/types";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
import {readOwnedContactGroups,editOwnedContactGroup,detachOwnedContactGroup} from "@/lib/platform/cutover/owned-contact-groups";

const job="1".repeat(32), another="2".repeat(32), promoted="3".repeat(32), contact="4".repeat(32), a="5".repeat(32), b="6".repeat(32);
const ids=["7".repeat(32),"8".repeat(32),"9".repeat(32),"a".repeat(32)];
const flagNames=["PLATFORM_NEON_ONLY","PLATFORM_NOTION_EXIT_GUARD_ENABLED","PLATFORM_N2_AUTHORITY_REQUIRED","PLATFORM_N2_AGGREGATES_ENABLED","PLATFORM_INVOICE_LIVE","NOTION_TOKEN","JOBS_ALLOWED_EMAILS","JOBS_SESSION_SECRET","PLATFORM_NEON_PRIMARY"] as const;
const envValues=["1","1","1","1","1","fixture-notion-token","fixture@example.test","synthetic-test-session-neon-only-123456","1"] as const;

test("Neon-only ordinary invoiceList returns all original paid links, preserves native billing files, and never contacts Notion",async t=>{
  const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","046_notion_backup_outbox.sql","051_flourish_quotes.sql","057_online_quotations.sql","053_job_contacts_note.sql"]});
  const prev=Object.fromEntries(flagNames.map(k=>[k,process.env[k]]));
  const originalFetch=globalThis.fetch;
  try{
    await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
    await d.query("ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
    await d.query(readFileSync(new URL("../db/drafts/n2-authority-candidate.sql",import.meta.url),"utf8"));
    await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at) VALUES($1,'emoro','Fixture ordinary','Invoicing','has_contact','2026-11-20T00:00:00Z'),($2,'emporo','Fixture historical','Quoting','has_contact','2026-11-20T00:00:00Z')",[job,promoted]);
    const transfer={jobId:promoted,business:"emporo" as const,expectedRevision:0,to:"prepared" as const,evidenceSha256:"f".repeat(64),approvalRef:"fixture"};
    await transitionN2Authority(d.query,transfer);await transitionN2Authority(d.query,{...transfer,to:"promoted",expectedRevision:1});
    for(const [i,kind,prefix] of [[0,"Deposit","deposit"],[1,"Stage 1","stage_1"],[2,"Stage 2","stage_2"],[3,"","general"]] as const){
      const number=`EMB_INV_020${i}`;
      await d.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,invoice_type) VALUES($1,'emoro',$2,$3,'Paid',$4)",[ids[i],number,job,kind]);
      const pdfPrefix=prefix==="general"?"final":prefix;
      await d.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id,url) VALUES($1,'emoro','invoice',$2,$3,$4,NULL),($5,'emoro','invoice',$2,$6,$7,NULL),($8,'emoro','invoice',$2,$9,NULL,$10)",[
        `doc-${i}`,ids[i],`${prefix}_doc`,`original-doc-${i}`,`pdf-${i}`,`${pdfPrefix}_pdf`,`original-pdf-${i}`,`url-${i}`,`${pdfPrefix}_url`,`https://drive.google.com/file/d/original-pdf-${i}/view`]);
    }
    await d.query("INSERT INTO platform.billing_docs(kind,business,job_id,number,revision,status,invoice_type,sections,created_by) VALUES('invoice','emoro',$1,'EMB_INV_0203',1,'issued','general',$2::jsonb,'fixture')",[job,JSON.stringify({docId:"current-native-doc",pdfId:"current-native-pdf",invoiceType:"general",paidAt:"2026-12-20",amountEx:"250"})]);
    await d.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,invoice_type) VALUES($1,'emoro','EMB_INV_0203',$2,'Paid','general')",["b".repeat(32),job]);
    await d.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,invoice_type,inactive) VALUES($1,'emoro','EMB_INV_0999',$2,'Cancelled','general',true)",["c".repeat(32),job]);
    await d.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status) VALUES($1,'emoro','EMB_Q_0101',$2,'Draft')",["d".repeat(32),job]);
    t.mock.module(new URL("../src/lib/platform/billing/quote-store.ts",import.meta.url).href,{namedExports:{...billing,openBillingQuery:async()=>({query:d.query,branch:testBranchId})}});
    for(let i=0;i<flagNames.length;i++)process.env[flagNames[i]!]=envValues[i]!;
    let providerCalls=0;globalThis.fetch=async()=>{providerCalls++;throw Error("Unexpected provider access")};
    const cookie=`${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("fixture@example.test"))}`;
    const {POST}=await import("@/app/jobs/api/invoice/route");
    const req=new Request("http://localhost:3000/jobs/api/invoice",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000",cookie},body:JSON.stringify({mode:"invoiceList",business:"emoro",jobId:job,title:"Fixture ordinary"})});
    const response=await POST(req);const body=await response.json();
    assert.equal(response.status,200,JSON.stringify(body));
    assert.equal(body.live,true);
    for(let i=0;i<3;i++){
      const result=body.invoices.find((r:{invoiceNumber:string})=>r.invoiceNumber===`EMB_INV_020${i}`);
      assert.equal(result.docId,`original-doc-${i}`);
      assert.equal(result.pdfUrl,`https://drive.google.com/file/d/original-pdf-${i}/view`);
    }
    const native=body.invoices.find((r:{invoiceNumber:string})=>r.invoiceNumber==="EMB_INV_0203");
    assert.equal(native.docId,"current-native-doc");assert.equal(native.pdfId,"current-native-pdf");
    assert.equal(native.amountEx,"250");
    assert.equal(body.invoices.filter((r:{invoiceNumber:string})=>r.invoiceNumber==="EMB_INV_0203").length,1);
    const duplicateSend = new Request("http://localhost:3000/jobs/api/invoice",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000",cookie},body:JSON.stringify({mode:"invoiceSend",business:"emoro",jobId:job,number:"EMB_INV_0203",title:"Fixture ordinary"})});
    assert.equal((await POST(duplicateSend)).status,409);
    const {invoiceNumberTexts}=await import("@/lib/platform/invoices/live-numbers");
    const {listQuoteIds}=await import("@/lib/jobs-app/quote-doc");
    assert.ok((await invoiceNumberTexts({business:"emoro",fetchImpl:globalThis.fetch})).includes("EMB_INV_0999"));
    assert.ok((await listQuoteIds("emoro",globalThis.fetch)).includes("EMB_Q_0101"));
    const {ensureNotionInvoiceDraft}=await import("@/lib/platform/invoices/doc-source");
    assert.equal(await ensureNotionInvoiceDraft({business:"emoro",jobId:job,type:"general",number:"EMB_INV_0203",docId:"current-native-doc",amountEx:"250",pageId:"",token:"fixture-notion-token",fetchImpl:globalThis.fetch}),"");
    const {loadNeonDeskDocs}=await import("@/lib/platform/cutover/source");
    const desk=await loadNeonDeskDocs("emoro","invoice",d.query,true);
    for(let i=0;i<3;i++){
      const found=desk.find(r=>r.number===`EMB_INV_020${i}`);
      assert.equal(found?.docId,`original-doc-${i}`);
      assert.equal(found?.pdfUrl,`https://drive.google.com/file/d/original-pdf-${i}/view`);
    }
    assert.equal(providerCalls,0);
    assert.equal(Number((await d.query<{n:string}>("SELECT count(*) n FROM platform.documents"))[0]!.n),12);
    // Global financial list used to query discarded Notion rows even with
    // ownership and N2 active, then fail when the legacy token was removed.
    await d.query("UPDATE platform.invoices SET inactive=true WHERE notion_id=$1",["b".repeat(32)]);
    t.mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
    const {POST:docsPOST}=await import("@/app/jobs/api/docs/route");
    const listRequest=()=>new Request("http://localhost:3000/jobs/api/docs",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000",cookie},body:JSON.stringify({kind:"invoice",business:"emoro"})});
    delete process.env.NOTION_TOKEN;
    const noToken=await docsPOST(listRequest());
    const noTokenBody=await noToken.json();
    assert.equal(noToken.status,200,JSON.stringify(noTokenBody));
    assert.equal(noTokenBody.rows.length,4);
    assert.equal(noTokenBody.rows.find((x:{number:string})=>x.number==="EMB_INV_0201").pdfUrl,"https://drive.google.com/file/d/original-pdf-1/view");
    process.env.NOTION_TOKEN="fixture-notion-token";
    const withToken=await docsPOST(listRequest());assert.equal(withToken.status,200);
    assert.equal(providerCalls,0,"neither Notion nor external providers are called for this read-only list");
  }finally{globalThis.fetch=originalFetch;for(const k of flagNames){if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k]}await d.close()}
});

test("real isolated PostgreSQL canonical tenant contact edits both verified mirrors and detaches only one job",async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","053_job_contacts_note.sql"]});
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','Fixture A','In Progress','has_contact'),($2,'emoro','Fixture B','In Progress','has_contact')",[job,another]);
  await d.query("INSERT INTO platform.contacts(notion_id,business,role,name,phone,email) VALUES($1,'emoro','tenant','Fixture Tenant','0412345678','fixture@example.test')",[contact]);
  await d.query("INSERT INTO platform.job_contacts(job_id,contact_id,role,note) VALUES($1,$3,'tenant','original note'),($2,$3,'tenant','other note')",[job,another,contact]);
  await d.query("INSERT INTO platform.job_tenants(id,job_id,business,name,phone,email) VALUES($1,$3,'emoro','Fixture Tenant','+61412345678','fixture@example.test'),($2,$4,'emoro','Fixture Tenant','0412345678','fixture@example.test')",[a,b,job,another]);
  assert.equal((await readOwnedContactGroups(d.query,"emoro",job)).length,1);
  await editOwnedContactGroup(d.query,"emoro",job,{pageId:contact,name:"Fixture Updated",phone:"+61412345679",email:"new@example.test",role:"tenant",note:"updated note"});
  assert.equal((await readOwnedContactGroups(d.query,"emoro",job))[0]!.contact.name,"Fixture Updated");
  assert.equal((await readOwnedContactGroups(d.query,"emoro",another))[0]!.contact.name,"Fixture Updated");
  assert.deepEqual((await d.query("SELECT name,email FROM platform.job_tenants ORDER BY id")),[{name:"Fixture Updated",email:"new@example.test"},{name:"Fixture Updated",email:"new@example.test"}]);
  await detachOwnedContactGroup(d.query,"emoro",job,contact);
  assert.deepEqual(await readOwnedContactGroups(d.query,"emoro",job),[]);
  assert.equal((await readOwnedContactGroups(d.query,"emoro",another)).length,1);
  assert.equal((await d.query("SELECT notion_id FROM platform.contacts")).length,1);
 }finally{await d.close()}
});
