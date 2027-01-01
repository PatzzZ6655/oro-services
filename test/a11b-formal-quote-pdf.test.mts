import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PDFDocument,StandardFonts} from "pdf-lib";
import {openIsolatedPg} from "./isolated-pg";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {assertMigrationChecksumIntegrity,PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071} from "@/lib/platform/gmail-production/production-safe-entry";
import {FORMAL_PDF_MIGRATION,formalPdfEnabled,formalPdfSchemaReady} from "@/lib/platform/quotes/online/formal-pdf/schema";
import {formalSnapshotInput,prepareFormalSource,hashBytes,type FormalQuoteRef,type FormalSource} from "@/lib/platform/quotes/online/formal-pdf/source";
import {publishFormalPair,publicFormalPdf,staffFormalPdf,formalPdfResponse} from "@/lib/platform/quotes/online/formal-pdf/service";
import {createSqlOnlineQuoteStore} from "@/lib/platform/quotes/online/sql-store";
import {readPublicQuote,withdrawQuoteLink,requestQuoteOtp,acceptQuoteLink} from "@/lib/platform/quotes/online/service";
import {createDryRunQuoteOtpMailer} from "@/lib/platform/quotes/online/mail";
import {parseFormalRef,handlePublicFormalPdf,handlePrepareFormalPair} from "@/lib/platform/quotes/online/formal-pdf/handle";
import {invoiceEditorEntity} from "@/lib/platform/invoices/editor/entities";
import {readFormalArchives} from "@/lib/platform/quotes/online/formal-pdf/archive-list";
import {planFormalPairMail,renderFormalPairEml} from "@/lib/platform/quotes/online/formal-pdf/mail-plan";
import {applyLatestDocumentAmounts,clearDocumentAmountCache} from "@/lib/jobs-app/doc-amount-read";
import {persistQuoteDocumentAmounts,useQuoteAmountStoreForTests} from "@/lib/jobs-app/quote-amount-store";
import {useDocumentAmountCacheQueryForTests} from "@/lib/jobs-app/doc-amount-cache";
import {formalMutationGuardOn,frozenFormalMutationBlocked} from "@/lib/platform/quotes/online/formal-pdf/mutation-guard";
import {testBranchId} from "@/lib/platform/automations/types";
import {setOnlineQuoteStoreForTests} from "@/lib/platform/quotes/online/runtime";
const now=new Date("2026-12-29T03:00:00Z");
const qref=(business:"emoro"|"emporo"="emoro"):FormalQuoteRef=>({business,jobId:"synthetic-job",quoteId:business==="emoro"?"EMB_Q_9999":"EMP_Q_9999",docId:"synthetic-doc-id-1",recipientEmail:"pm@example.invalid"});
function sourceText(ref:FormalQuoteRef){
 const e=invoiceEditorEntity(ref.business);
 return ["QUOTATION","ABN: "+e.abn+" | Email: "+e.email,"QUOTE TO","QUOTATION DETAILS","Synthetic Agency","Property Address: 99 Synthetic Test Road","Quote No: "+ref.quoteId,"Date Issued: 2026-12-29","Valid Until: 2027-01-12","SERVICE OVERVIEW","Synthetic test repair.","SCOPE OF WORKS","Synthetic repair scope.","INCLUSIONS","Labour and materials.","PRICING","Estimated Total (excl. GST):","$ 500.00","ESTIMATED TOTAL (incl. GST):","$ 550.00","PAYMENT SCHEDULE","Deposit 50% $275.00","Final Payment 50% $275.00","QUALITY ASSURANCE","Synthetic only.","NOTES","All works are subject to our standard terms and conditions at orosvc.com/terms."].join("\n");
}
async function pdf(text:string){
 const p=await PDFDocument.create(),font=await p.embedFont(StandardFonts.Helvetica);
 let page=p.addPage([595,842]),y=790;
 for(const line of text.split("\n")){if(y<40){page=p.addPage([595,842]);y=790}page.drawText(line,{x:40,y,size:9,font});y-=23}
 return Buffer.from(await p.save());
}
function docs(text:string,revisionId="test-revision"){return {revisionId,title:"Synthetic Quote",body:{content:text.split("\n").map(line=>({paragraph:{elements:[{textRun:{content:line+"\n"}}]}}))}}}
function mockFetch(input:{text:string;bytes:Buffer;afterText?:string;afterRevision?:string;exportStatus?:number}):typeof fetch{
 let reads=0;
 return (async(url:RequestInfo|URL)=>{
  const s=String(url);assert.ok(s.includes("googleapis.com"));
  if(s.includes("/export?"))return new Response(new Uint8Array(input.bytes),{status:input.exportStatus??200,headers:{"content-type":"application/pdf"}});
  if(s.includes("/documents/")){reads++;return Response.json(docs(reads===1?input.text:input.afterText??input.text,reads===1?"test-revision":input.afterRevision??"test-revision"))}
  throw Error("external request forbidden");
 }) as typeof fetch;
}
async function source(ref=qref(),text=sourceText(ref)):Promise<FormalSource>{
 const bytes=await pdf(text);
 return prepareFormalSource(ref,"synthetic-token",mockFetch({text,bytes}),now);
}
const all=["056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql","064_invoice_lifecycle_backfill_audit.sql","066_invoice_lifecycle_atomic_write.sql","065_invoice_lifecycle_backfill.sql","067_a9b2_gmail_anti_duplication.sql","068_phase9b2_stage1_production_gmail.sql","069_phase9b2_stage2cd_session_recovery.sql","070_phase9b2_stage2cd_production_admission.sql","071_a11_link_persistence.sql"];
async function db(){
 const db=await openIsolatedPg({migrations:all});
 // 071 prereq must be actually registered before applying 072.
 for(const n of all)await db.query("SELECT platform.register_schema_migration($1,$2,$3,$4)",[n,computeMigrationChecksum(readFileSync(new URL("../db/migrations/"+n,import.meta.url))),"a11b-test","synthetic"]);
 const sql=readFileSync(new URL("../db/migrations/"+FORMAL_PDF_MIGRATION,import.meta.url),"utf8");
 await runQueryTransaction(db.query,async tx=>{await tx(sql);await tx("SELECT platform.register_schema_migration($1,$2,$3,$4)",[FORMAL_PDF_MIGRATION,computeMigrationChecksum(sql),"a11b-test","synthetic"])});
 return db;
}
async function addQuote(database:Awaited<ReturnType<typeof db>>,ref:FormalQuoteRef){
 // Existing job quote and file reference, not a duplicate quote.
 await database.query("INSERT INTO platform.jobs(notion_id,business,contact_state,title) VALUES($1,$2,'contact_pending','Synthetic job')",[ref.jobId,ref.business]);
 await database.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,quoted_amount_ex_gst) VALUES($1,$2,$3,$4,'Draft',500.00)",[ref.business+"-quote",ref.business,ref.quoteId,ref.jobId]);
 await database.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES($1,$2,'quote',$3,'quote_doc',$4)",[ref.business+"-doc",ref.business,ref.business+"-quote",ref.docId]);
}
test("A11B no new renderer, exact original PDF bytes and canonical single-price source for both brands",async()=>{
 for(const b of ["emoro","emporo"] as const){
  const ref=qref(b),text=sourceText(ref),bytes=await pdf(text);
  const formal=await prepareFormalSource(ref,"synthetic-token",mockFetch({text,bytes}),now);
  assert.deepEqual(formal.bytes,bytes);assert.equal(formal.pdfSha256,hashBytes(bytes));assert.equal(formal.input.quoteNumber,ref.quoteId);
  assert.equal(formal.input.expiresAt,"2027-01-12T13:00:00.000Z");
  assert.deepEqual(formal.input.lineItems,[{label:"Formal quotation total (see PDF for full scope and conditions)",amountExGstCents:50000,gstCents:5000,amountIncGstCents:55000}]);
 }
});
test("A11B retires unsupported options/ranges/time-rate/variations, unresolved placeholders, mismatched GST/brand",()=>{
 const ref=qref(),text=sourceText(ref);
 for(const mod of [text+"\nOption 1: Essential Range",text+"\nVARIATION TO QUOTE",text+"\nBecause time-and-materials",text+"\n{{job_specific_note}}",text.replace("$ 550.00","$ 549.00"),text.replace("EMB_Q_9999","EMP_Q_9999"),text+"\nEstimated Total (excl. GST): $500.00"]){
  assert.throws(()=>formalSnapshotInput(ref,mod,now),/formal quotation|Invalid dollar amount/);
 }
});
test("A11B strict Drive export fails closed for 403, revision race, source/PDF mismatched or partial",async()=>{
 const ref=qref(),text=sourceText(ref),bytes=await pdf(text);
 for(const fixture of [{text,bytes,exportStatus:403},{text,bytes,afterRevision:"other"},{text,bytes,afterText:text+" altered"},{text,bytes:await pdf(text.replace("Synthetic repair scope.","Different scope."))},{text,bytes:await pdf(text.replace("$ 550.00","$ 551.00"))}]){
   await assert.rejects(prepareFormalSource(ref,"synthetic-token",mockFetch(fixture),now));
 }
});
test("A11B default OFF and unbound input refused; no provider calls",async()=>{
 assert.equal(formalPdfEnabled({}),false);assert.equal(formalPdfEnabled({PLATFORM_QUOTE_PDF_PAIR_ENABLED:"true"}),false);assert.equal(parseFormalRef({...qref(),docId:"https://evil.invalid"}),null);
 const prior=process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;delete process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;
 try{assert.equal((await handlePrepareFormalPair(new Request("https://example.invalid",{method:"POST",body:"{}"}))).status,404);assert.equal((await handlePublicFormalPdf(new Request("https://example.invalid"),"fake")).status,404)}finally{if(prior!==undefined)process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED=prior}
});
test("A11B PG exact ledger and immutable PDF pair: one record, retries no duplicates, public/staff exact bytes, withdrawn token blocked",async()=>{
 const database=await db();
 try{
  assert.equal(await formalPdfSchemaReady(database.query),true);
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:database.query,mode:"production"}),{ok:true});
  const ref=qref();await addQuote(database,ref);const s=await source(ref);
  const store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const second=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const result=await publishFormalPair(s,store,now);assert.ok(result.ok);const link=result.value.link;
  assert.equal(link.snapshot.formalPdf?.sha256,s.pdfSha256);
  const first=await publicFormalPdf(result.value.token,second,now);assert.ok(first);assert.deepEqual(first.artifact.bytes,s.bytes);
  const mail=planFormalPairMail(first.link,first.artifact,result.value.token);
  assert.equal(mail.to,ref.recipientEmail);assert.equal(mail.attachment.contentDisposition,"attachment");assert.deepEqual(mail.attachment.content,s.bytes);assert.match(mail.html,/View quotation/);assert.doesNotMatch(mail.html,/View &amp; Accept Quotation/);assert.match(mail.text,/Please reply with your approval or purchase order/);assert.ok(mail.text.includes(mail.onlineUrl));
  const eml=(await renderFormalPairEml(first.link,first.artifact,result.value.token)).toString("utf8");assert.match(eml,/X-Unsent: 1/i);assert.match(eml,/Content-Disposition: attachment; filename=EMB_Q_9999.pdf/i);assert.ok(eml.replace(/\r?\n/g,"").includes(s.bytes.toString("base64")));
  assert.throws(()=>planFormalPairMail(first.link,first.artifact,"tampered"),/mismatch/);
  const response=formalPdfResponse(first.link,first.artifact);assert.deepEqual(Buffer.from(await response.arrayBuffer()),s.bytes);assert.match(response.headers.get("content-disposition")??"",/EMB_Q_9999.pdf/);assert.equal(response.headers.get("cache-control"),"no-store, private");
  assert.equal(await publicFormalPdf("tampered",store,now),null);assert.equal(await publicFormalPdf(result.value.token,store,new Date("2027-02-01")),null);
  assert.equal((await readPublicQuote(result.value.token,{store:second,now})).available,true);
  assert.equal((await publishFormalPair(s,second,now)).ok,false);
  assert.equal((await database.query<{n:number}>("SELECT count(*)::int AS n FROM platform.quote_links"))[0]?.n,1);
  assert.equal((await database.query<{n:number}>("SELECT count(*)::int AS n FROM platform.quotes"))[0]?.n,1);
  for(const sql of ["UPDATE platform.quote_formal_pdfs SET source_revision='tampered'","DELETE FROM platform.quote_formal_pdfs","TRUNCATE platform.quote_formal_pdfs"])await assert.rejects(database.query(sql),/append-only/);
  const archives=await readFormalArchives(database.query,ref.business,ref.jobId);assert.equal(archives.length,1);assert.equal(archives[0]?.id,link.id);
  await database.query("UPDATE platform.quotes SET quoted_amount_ex_gst=555 WHERE quote_number=$1",[ref.quoteId]);assert.equal((await readPublicQuote(result.value.token,{store,now})).available,false);
  await database.query("UPDATE platform.quotes SET quoted_amount_ex_gst=500 WHERE quote_number=$1",[ref.quoteId]);
  await database.query("UPDATE platform.quotes SET status='Accepted' WHERE quote_number=$1",[ref.quoteId]);assert.equal((await readPublicQuote(result.value.token,{store,now})).available,false);
  await database.query("UPDATE platform.quotes SET status='Draft' WHERE quote_number=$1",[ref.quoteId]);
  assert.ok((await withdrawQuoteLink({quoteLinkId:link.id,reason:"Synthetic revised scope"},{store,now})).ok);
  assert.equal(await publicFormalPdf(result.value.token,store,now),null);assert.deepEqual((await staffFormalPdf(link.id,store))?.artifact.bytes,s.bytes);
  assert.equal(await publicFormalPdf(result.value.token,createSqlOnlineQuoteStore(database.query,{orgId:"other",requireTransaction:true,formalPdf:true}),now),null);
 }finally{await database.close()}
});
test("A11B PG proof failure rollback and unregistered/mismatched source refused",async()=>{
 const database=await db();
 try{
  const ref=qref("emporo"),s=await source(ref),store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const notFound=await publishFormalPair(s,store,now);assert.equal(notFound.ok,false);
  await addQuote(database,ref);
  await database.query("CREATE FUNCTION platform.a11b_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test injected failure'; END $$; CREATE TRIGGER a11b_test_fail BEFORE INSERT ON platform.quote_formal_pdfs FOR EACH ROW EXECUTE FUNCTION platform.a11b_test_fail()");
  await assert.rejects(publishFormalPair(s,store,now),/test injected failure/);
  assert.equal((await database.query<{n:number}>("SELECT count(*)::int AS n FROM platform.quote_links"))[0]?.n,0);
  await database.query("ALTER TABLE platform.quote_formal_pdfs DISABLE TRIGGER a11b_pdf_immutable");
  assert.equal(await formalPdfSchemaReady(database.query),false);
  assert.deepEqual(await assertMigrationChecksumIntegrity({query:database.query,mode:"production"}),{ok:false,reason:"schema_072_incomplete"});
 }finally{await database.close()}
});
test("A11B staff PDF and email routes require auth before handling; old mint does not bypass mandatory formal pair",async()=>{
  for(const path of ["../src/app/jobs/api/quotes/online/formal/route.ts","../src/app/jobs/api/quotes/online/formal/pdf/route.ts","../src/app/jobs/api/quotes/online/formal/email/route.ts"]){
    const t=readFileSync(new URL(path,import.meta.url),"utf8");assert.ok(t.indexOf("await requireJobsUser(request)")<t.lastIndexOf("return handle"));
  }
  const env=process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED="1";
  try{
    const {handleStaffMintQuote}=await import("@/lib/platform/quotes/online/handle");
    assert.equal((await handleStaffMintQuote(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({business:"emoro",quoteId:"EMB_Q_9999",recipientEmail:"pm@example.invalid"})}))).status,409);
  }finally{if(env===undefined)delete process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;else process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED=env}
});
test("A11B public HTTP downloads and staff email draft return frozen bytes, no redirects; revocation blocks token",async()=>{
 const database=await db();const env=process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;
 process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED="1";
 try{
  const realNow=new Date();const date=realNow.toISOString().slice(0,10),future=new Date(realNow.getTime()+14*86400000).toISOString().slice(0,10);const ref=qref(),text=sourceText(ref).replace("2026-12-29",date).replace("2027-01-12",future);
  const bytes=await pdf(text),s=await prepareFormalSource(ref,"synthetic-token",mockFetch({text,bytes}),realNow);await addQuote(database,ref);const store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const pair=await publishFormalPair(s,store,realNow);assert.ok(pair.ok);
  setOnlineQuoteStoreForTests(store);
  const {handleStaffFormalPairEmail}=await import("@/lib/platform/quotes/online/formal-pdf/handle");
  const request=new Request("https://example.invalid");
  const download=await handlePublicFormalPdf(request,pair.value.token);assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),s.bytes);
  const draft=await handleStaffFormalPairEmail(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({quoteLinkId:pair.value.link.id,token:pair.value.token})}));assert.equal(draft.status,200);assert.equal(draft.headers.get("content-type"),"message/rfc822");assert.ok((await draft.text()).includes("X-Unsent: 1"));
  const invalid=await handleStaffFormalPairEmail(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({quoteLinkId:"other-id",token:pair.value.token})}));assert.equal(invalid.status,404);
  await withdrawQuoteLink({quoteLinkId:pair.value.link.id},{store,now:realNow});
  assert.equal((await handlePublicFormalPdf(request,pair.value.token)).status,404);
 }finally{setOnlineQuoteStoreForTests(null);if(env===undefined)delete process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED;else process.env.PLATFORM_QUOTE_PDF_PAIR_ENABLED=env;await database.close()}
});

test("A11B PDF-bound decision uses exact immutable snapshot, no second acceptance or issuance",async()=>{
 const database=await db();try{
  const ref=qref("emporo");await addQuote(database,ref);const s=await source(ref),store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const pair=await publishFormalPair(s,store,now);assert.ok(pair.ok);let code="";
  const secret="synthetic-secret-with-no-provider";
  const mailer={async send(input:Parameters<ReturnType<typeof createDryRunQuoteOtpMailer>["send"]>[0]){code=input.code;return createDryRunQuoteOtpMailer().send(input)}};
  const request=await requestQuoteOtp({token:pair.value.token,email:ref.recipientEmail},{store,secret,mailer,now});assert.ok(request.ok);
  const decision=await acceptQuoteLink({token:pair.value.token,signerName:"Synthetic PM",signerEmail:ref.recipientEmail,otp:code},{store,secret,now});assert.ok(decision.ok);
  const audits=await store.listAudit(pair.value.link.id);assert.equal(audits.length,1);assert.equal(audits[0]?.snapshotHash,pair.value.link.snapshotHash);
  assert.equal((await staffFormalPdf(pair.value.link.id,store))?.link.snapshot.formalPdf?.sha256,s.pdfSha256);
  assert.equal((await publishFormalPair(s,store,now)).ok,false);
  assert.equal((await acceptQuoteLink({token:pair.value.token,signerName:"Synthetic PM",signerEmail:ref.recipientEmail,otp:code},{store,secret,now})).ok,false);
 }finally{await database.close()}
});

test("A11B staff amounts remain frozen for both brands after editable Docs change, ordinary quotes still update", async () => {
 const database=await db();
 await database.query(readFileSync(new URL("../db/migrations/013_platform_job_edits.sql",import.meta.url),"utf8"));
 const previous=process.env.PLATFORM_NEON_ONLY;
 process.env.PLATFORM_NEON_ONLY="1";
 useQuoteAmountStoreForTests({query:database.query,branch:testBranchId});
 useDocumentAmountCacheQueryForTests(null);
 try {
   for(const business of ["emoro","emporo"] as const){
     const ref={...qref(business),jobId:business+"-synthetic-job"};
     await addQuote(database,ref);
     await database.query("UPDATE platform.jobs SET notion_created_at='2026-12-20T00:00:00Z', amount_ex_gst=500 WHERE notion_id=$1",[ref.jobId]);
     const store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
     assert.ok((await publishFormalPair(await source(ref),store,now)).ok);
     const row={id:business+"-quote",business,jobId:ref.jobId,number:ref.quoteId,docId:ref.docId,pdfUrl:"",amountInc:"999.00",amountEx:"900.00",amountNote:"stale"};
     await applyLatestDocumentAmounts([row],false,(async()=>{throw Error("Frozen quote must not fetch Drive")}) as typeof fetch);
     assert.equal(row.amountInc,"550.00");assert.equal(row.amountEx,"500.00");assert.equal(row.amountNote,"");
     await persistQuoteDocumentAmounts([{...row,amountInc:"999.00",amountEx:"900.00"}]);
     assert.equal((await database.query<{quoted_amount_ex_gst:string}>("SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id=$1",[row.id]))[0]?.quoted_amount_ex_gst,"500.00");
     assert.equal((await database.query<{amount_ex_gst:string}>("SELECT amount_ex_gst FROM platform.jobs WHERE notion_id=$1",[ref.jobId]))[0]?.amount_ex_gst,"500.00");
     await assert.rejects(applyLatestDocumentAmounts([{...row,jobId:"wrong-job"}]),/identity/);
   }
   const ordinary={...qref(),jobId:"ordinary-job",quoteId:"EMB_Q_9998",docId:"ordinary-doc"};
   await database.query("INSERT INTO platform.jobs(notion_id,business,contact_state,title,notion_created_at,amount_ex_gst) VALUES($1,'emoro','contact_pending','Synthetic job','2026-12-20T00:00:00Z',500)",[ordinary.jobId]);
   await database.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,quoted_amount_ex_gst) VALUES('ordinary-quote','emoro',$1,$2,'Draft',500)",[ordinary.quoteId,ordinary.jobId]);
   await database.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('ordinary-doc-row','emoro','quote','ordinary-quote','quote_doc',$1)",[ordinary.docId]);
   await persistQuoteDocumentAmounts([{id:"ordinary-quote",jobId:ordinary.jobId,business:"emoro",number:ordinary.quoteId,docId:ordinary.docId,amountInc:"660.00",amountEx:"600.00"}]);
   assert.equal((await database.query<{quoted_amount_ex_gst:string}>("SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id='ordinary-quote'"))[0]?.quoted_amount_ex_gst,"600.00");
   assert.equal((await database.query<{amount_ex_gst:string}>("SELECT amount_ex_gst FROM platform.jobs WHERE notion_id='ordinary-job'"))[0]?.amount_ex_gst,"600.00");
   useQuoteAmountStoreForTests(null);
   await assert.rejects(applyLatestDocumentAmounts([{id:"ordinary-quote",docId:"ordinary-doc",pdfUrl:"",amountInc:"660.00"}]),/authority unavailable/);
 }finally{
   if(previous===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=previous;
   useQuoteAmountStoreForTests(undefined);useDocumentAmountCacheQueryForTests(undefined);clearDocumentAmountCache();
   await database.close();
 }
});

test("A11B a background amount write racing publication waits for the quote lock and preserves the signed amount", async () => {
 const database=await db();
 await database.query(readFileSync(new URL("../db/migrations/013_platform_job_edits.sql",import.meta.url),"utf8"));
 const prior=process.env.PLATFORM_NEON_ONLY;
 process.env.PLATFORM_NEON_ONLY="1";
 useQuoteAmountStoreForTests({query:database.query,branch:testBranchId});
 let pending:Promise<void>|undefined;
 try{
   const ref=qref();await addQuote(database,ref);
   await database.query("UPDATE platform.jobs SET notion_created_at='2026-12-20T00:00:00Z',amount_ex_gst=500 WHERE notion_id=$1",[ref.jobId]);
   const s=await source(ref);
   const row={id:"emoro-quote",business:"emoro",jobId:ref.jobId,number:ref.quoteId,docId:ref.docId,amountInc:"660.00",amountEx:"600.00"};
   await runQueryTransaction(database.query,async tx=>{
     await tx("SELECT notion_id FROM platform.quotes WHERE notion_id='emoro-quote' FOR UPDATE");
     pending=persistQuoteDocumentAmounts([row]);
     let waiting=false;
     for(let i=0;i<60;i++){
       const [status]=await database.query<{n:number}>(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT notion_id FROM platform.quotes WHERE notion_id=%FOR UPDATE'`);
       if(Number(status?.n)>0){waiting=true;break;}
       await new Promise(resolve=>setTimeout(resolve,10));
     }
     assert.ok(waiting,"background writer must actually wait on the same row lock");
     const store=createSqlOnlineQuoteStore(tx,{orgId:"oro",requireTransaction:true,formalPdf:true});
     assert.ok((await publishFormalPair(s,store,now)).ok);
   });
   await pending;
   assert.equal((await database.query<{quoted_amount_ex_gst:string}>("SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id='emoro-quote'"))[0]?.quoted_amount_ex_gst,"500.00");
   assert.equal((await database.query<{amount_ex_gst:string}>("SELECT amount_ex_gst FROM platform.jobs WHERE notion_id=$1",[ref.jobId]))[0]?.amount_ex_gst,"500.00");
 }finally{
   await pending?.catch(()=>undefined);
   if(prior===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=prior;
   useQuoteAmountStoreForTests(undefined);
   await database.close();
 }
});

test("formal staff refresh/reuse guard protects the exact source without blocking unrelated drafts or withdrawn versions", async()=>{
 const database=await db();
 try{
  const ref=qref();await addQuote(database,ref);
  const store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
  const pair=await publishFormalPair(await source(ref),store,now);assert.ok(pair.ok);
  const check=(input:Parameters<typeof frozenFormalMutationBlocked>[1])=>frozenFormalMutationBlocked(database.query,input);
  assert.equal(await check({business:ref.business,jobId:ref.jobId,number:ref.quoteId}),true);
  assert.equal(await check({business:ref.business,jobId:ref.jobId,pageId:"emoro-quote"}),true);
  assert.equal(await check({business:"emporo",jobId:"wrong-job",number:"wrong-number",docId:ref.docId}),true);
  assert.equal(await check({business:"emporo",jobId:"another-job",number:ref.quoteId}),false);
  assert.equal(await check({business:ref.business,jobId:ref.jobId,number:"EMB_Q_9998",docId:"other-doc"}),false);
  assert.equal(formalMutationGuardOn({PLATFORM_NEON_ONLY:"1"}),true);
  assert.equal(formalMutationGuardOn({PLATFORM_QUOTE_PDF_PAIR_ENABLED:"0"}),false);
  assert.ok((await withdrawQuoteLink({quoteLinkId:pair.value.link.id,reason:"Synthetic revision"},{store,now})).ok);
  assert.equal(await check({business:ref.business,jobId:ref.jobId,number:ref.quoteId,docId:ref.docId}),false);
  const route=readFileSync(new URL("../src/app/jobs/api/quote/route.ts",import.meta.url),"utf8");
  const refresh=route.slice(route.indexOf('input.mode === "quoteRefresh"'),route.indexOf('input.mode === "quoteSimple"'));
  assert.ok(refresh.indexOf("frozenFormalMutationBlocked")<refresh.indexOf("quoteDriveToken"));
  const create=route.slice(route.indexOf('input.mode === "quoteCreate"'),route.indexOf('input.mode === "quoteDocRefresh"'));
  assert.ok(create.indexOf("frozenFormalMutationBlocked")<create.indexOf("claimRealQuoteNumber"));
 }finally{await database.close()}
});


test("explicit quote Update alone commits the exact verified total, retains unrelated jobs and rejects stale, ambiguous or frozen identity",async()=>{
 const database=await db();
 try{
   await database.query(readFileSync(new URL("../db/migrations/013_platform_job_edits.sql",import.meta.url),"utf8"));
   await database.query("ALTER TABLE platform.quotes ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
   const {prepareExplicitQuoteAmount,commitExplicitQuoteAmount,verifyExplicitQuotePdf,saveNativeQuoteDraftDoc}=await import("@/lib/jobs-app/explicit-quote-amount");
   const ref={...qref(),jobId:"explicit-job",quoteId:"EMB_Q_9997",docId:"explicit-doc"};
   await addQuote(database,ref);
   await database.query("UPDATE platform.jobs SET amount_ex_gst=500 WHERE notion_id=$1",[ref.jobId]);
   const row={business:ref.business,jobId:ref.jobId,number:ref.quoteId,pageId:"emoro-quote",docId:ref.docId};
   const text="Estimated Total (excl. GST): $600.00\nEstimated Total (incl. GST): $660.00";
   const read=()=>database.query<{amount:string}>("SELECT quoted_amount_ex_gst::text AS amount FROM platform.quotes WHERE notion_id=$1",[row.pageId]);
   const prepared=await prepareExplicitQuoteAmount(database.query,row,text,ref.quoteId);
   assert.ok(prepared);
   await verifyExplicitQuotePdf(prepared!,await pdf("Quote No: "+ref.quoteId+"\n"+text));
   await assert.rejects(verifyExplicitQuotePdf(prepared!,await pdf("Quote No: "+ref.quoteId+"\nEstimated Total (excl. GST): $500.00\nEstimated Total (incl. GST): $550.00")),/does not match/);
   assert.equal((await read())[0]?.amount,"500.00");
   for (const bad of [{...row,business:"emporo" as const},{...row,jobId:"wrong-job"},{...row,docId:"wrong-doc"},{...row,number:"EMB_Q_9999"}]){
     await assert.rejects(prepareExplicitQuoteAmount(database.query,bad,text,ref.quoteId),/matched exactly/);
   }
   await assert.rejects(prepareExplicitQuoteAmount(database.query,row,"Estimated Total (excl. GST): $400.00\nEstimated Total (incl. GST): $660.00",ref.quoteId),/disagree/);
   assert.equal((await prepareExplicitQuoteAmount(database.query,row,"Estimated Total (incl. GST): $330.00\nEstimated Total (incl. GST): $440.00",ref.quoteId))?.amount,null);
   assert.equal(await commitExplicitQuoteAmount(database.query,prepared!,{id:"synthetic-pdf-first",url:"https://drive.google.com/file/d/synthetic-pdf-first/view",issueDate:"2026-12-31"}),true);
   assert.equal((await read())[0]?.amount,"600.00");
   const pointers=await database.query<{label:string;external_id:string|null;url:string|null}>("SELECT label,external_id,url FROM platform.documents WHERE parent_id=$1 ORDER BY label",[row.pageId]);
   assert.equal(pointers.find(x=>x.label==="quote_pdf")?.external_id,"synthetic-pdf-first");
   assert.equal(pointers.find(x=>x.label==="quote_url")?.url,"https://drive.google.com/file/d/synthetic-pdf-first/view");
   assert.equal(pointers.find(x=>x.label==="quote_doc")?.external_id,ref.docId);
   assert.equal((await database.query<{amount:string}>("SELECT amount_ex_gst::text AS amount FROM platform.jobs WHERE notion_id=$1",[ref.jobId]))[0]?.amount,"600.00");
   assert.equal(await commitExplicitQuoteAmount(database.query,prepared!),false);
   const another={...row,number:"EMB_Q_9996",pageId:"other-quote",docId:"other-doc"};
   await database.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,quoted_amount_ex_gst) VALUES($1,'emoro',$2,$3,'Draft',600)",[another.pageId,another.number,another.jobId]);
   await database.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('duplicate-doc','emoro','quote',$1,'quote_doc',$2)",[another.pageId,ref.docId]);
   await assert.rejects(prepareExplicitQuoteAmount(database.query,row,text,ref.quoteId),/matched exactly/);
   await database.query("DELETE FROM platform.documents WHERE id='duplicate-doc'");
   assert.equal(await saveNativeQuoteDraftDoc(database.query,another),true);
   assert.equal(await saveNativeQuoteDraftDoc(database.query,another),true);
   assert.equal(await saveNativeQuoteDraftDoc(database.query,{...another,docId:"wrong-replacement"}),false);
   assert.equal(await saveNativeQuoteDraftDoc(database.query,{...another,business:"emporo"}),false);
   const next=await prepareExplicitQuoteAmount(database.query,row,"Estimated Total (excl. GST): $700.00\nEstimated Total (incl. GST): $770.00",ref.quoteId);
   assert.ok(next);
   assert.equal(await commitExplicitQuoteAmount(database.query,next!),true);
   assert.equal((await read())[0]?.amount,"700.00");
   assert.equal((await database.query<{amount:string}>("SELECT amount_ex_gst::text AS amount FROM platform.jobs WHERE notion_id=$1",[ref.jobId]))[0]?.amount,"600.00");
   const frozen={...qref("emporo"),jobId:"frozen-explicit-job",docId:"frozen-explicit-doc"};
   await addQuote(database,frozen);
   const frozenRef={business:frozen.business,jobId:frozen.jobId,number:frozen.quoteId,pageId:"emporo-quote",docId:frozen.docId};
   const wouldChange=await prepareExplicitQuoteAmount(database.query,frozenRef,text,frozen.quoteId);
   assert.ok(wouldChange);
   const store=createSqlOnlineQuoteStore(database.query,{orgId:"oro",requireTransaction:true,formalPdf:true});
   assert.ok((await publishFormalPair(await source(frozen),store,now)).ok);
   assert.equal(await commitExplicitQuoteAmount(database.query,wouldChange!),false);
   assert.equal((await database.query<{amount:string}>("SELECT quoted_amount_ex_gst::text AS amount FROM platform.quotes WHERE notion_id='emporo-quote'"))[0]?.amount,"500.00");
 }finally{await database.close()}
});

test("A11B detailed online quote view takes scope, exclusions and terms only from verified original source",async()=>{
 const {buildQuoteSnapshot,parseFrozenQuoteSnapshot,publicQuoteSnapshot}=await import("@/lib/platform/quotes/online/snapshot");
 const ref=qref();const text=sourceText(ref).replace("PRICING\n","EXCLUSIONS\nNo concealed repairs.\nPRICING\n");const bytes=await pdf(text);
 const formal=await prepareFormalSource(ref,"synthetic-token",mockFetch({text,bytes}),now);
 const d=formal.input.formalDetails!;assert.equal(d.issueDate,"2026-12-29");assert.deepEqual(d.sections.find(x=>x.heading==="Scope of works"),{heading:"Scope of works",text:"Synthetic repair scope."});assert.equal(d.sections.find(x=>x.heading==="Exclusions")?.text,"No concealed repairs.");assert.match(d.sections.find(x=>x.heading==="Payment schedule")?.text??"",/275\.00/);
 const snapshot=buildQuoteSnapshot({business:ref.business,expiresAt:formal.input.expiresAt!,formalPdf:formal.input.formalPdf,formalDetails:d,lineItems:formal.input.lineItems as never});
 assert.deepEqual(parseFrozenQuoteSnapshot(snapshot),snapshot);assert.deepEqual(publicQuoteSnapshot(snapshot).formalDetails,d);
 assert.equal(parseFrozenQuoteSnapshot({...snapshot,formalDetails:{...d,sections:[{heading:"Exclusions",text:"Altered."}]}}),null);
 const legacy=buildQuoteSnapshot({business:ref.business,expiresAt:formal.input.expiresAt!,formalPdf:formal.input.formalPdf,lineItems:formal.input.lineItems as never});
 assert.equal(Object.hasOwn(legacy,"formalDetails"),false);assert.deepEqual(parseFrozenQuoteSnapshot(legacy),legacy);
});
