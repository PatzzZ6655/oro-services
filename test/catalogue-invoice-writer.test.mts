import {test} from "node:test";
import assert from "node:assert/strict";
import {invoiceEditorEntity} from "@/lib/platform/invoices/editor/entities";
import {invoiceTemplates,draftInvoiceFolder,invoiceModulesOff} from "@/lib/platform/billing/invoice-copy";
import {a10Sha256,type A10Template} from "@/lib/platform/invoices/a10-production-template";
import {extractA9DocsText} from "@/lib/platform/invoices/a9-document-content";
import {writeCatalogueGeneralInvoiceCopy} from "@/lib/platform/drive/catalogue-invoice";
import {invoiceAmountTableRows,initialServiceVersions} from "@/lib/platform/service-catalogue/library";
import {reviewLibraryPrice} from "@/lib/platform/service-catalogue/library-review";
import {prepareCatalogueDocument} from "@/lib/platform/service-catalogue/document-preflight";

const copyId="fixture-catalogue-copy-001";
const sourceId="fixture-catalogue-template-001";
const parent="fixture-template-parent-001";
const entity=invoiceEditorEntity("emoro");
const identity={orgId:"oro",business:"emoro" as const,jobId:"a".repeat(32),documentKind:"general_invoice" as const,asOf:"2027-01-01"};
const selection={orgId:"oro",billingEntity:"emoro" as const,asOf:identity.asOf,attendances:[{attendanceId:"fixture",serviceIds:["emp-plumb-unclog-waste-basin","emp-plumb-initial-leak-investigation"],plumbingMinutes:90}],items:[],custom:[]};
const review=reviewLibraryPrice(identity,selection,initialServiceVersions);
const plan=prepareCatalogueDocument({identity,selection,reviewHash:review.reviewHash,invoiceType:"general"},initialServiceVersions,{quotes:0,invoices:0,other:0});
const baseHeader=[entity.tradingName,entity.abn,entity.bank.bsb,entity.bank.accountNumber,"Terms"].join("\n");
const blankHeader=baseHeader+"\ncustomer_name property_address invoice_number invoice_date due_date\n";
const filledHeader=baseHeader+"\nFictional customer\nFictional address\nEMB_INV_0999\n2027-01-01\n2027-01-31\n";
const skeleton=[["Description","Amount (AUD)"],["Labour","$ {{labour_amount}}"],["Subtotal (excl. GST):","$ subtotal_ex_gst"],["GST (10%):","$ gst_amount"],["TOTAL (incl. GST) — AMOUNT DUE:","$ total_inc_gst"]];
const full=[...skeleton.slice(0,2),["Materials","$ {{materials_amount}}"],["Call-out Fee","$ {{callout_fee}}"],["Other / Variation: {{variation_desc}}","$ {{variation_amount}}"],["Less: Call-out Fee Deduction (if proceeding)","-$ {{callout_deduction}}"],...skeleton.slice(2)];
const grown=[...skeleton.slice(0,2),["",""],["",""],["",""],...skeleton.slice(2)];
const result=[skeleton[0]!,...invoiceAmountTableRows(plan.snapshot).map(row=>[row.description,row.amount])];
function doc(rows:string[][],header:string,step:number){
 let index=header.length+10;
 return {documentId:copyId,revisionId:"fixture-rev-"+step,body:{content:[{startIndex:1,endIndex:header.length+1,paragraph:{elements:[{textRun:{content:header}}]}},{startIndex:header.length+3,endIndex:header.length+5000,table:{tableRows:rows.map(row=>({tableCells:row.map(value=>{const content=value+"\n";const startIndex=index;index+=content.length;const endIndex=index;index+=3;return {content:[{startIndex,endIndex,paragraph:{elements:[{textRun:{content}}]}}]};})}))}}]}};
}
const record:A10Template={business:"emoro",kind:"general",docId:sourceId,originalId:invoiceTemplates.emoro.general,parentId:parent,driveVersion:"42",textSha256:a10Sha256(extractA9DocsText(doc(full,blankHeader,0)))};
function mock(badFinal=false){
 let step=0;
 const writes:string[]=[];
 const fetchImpl=(async (url,init)=>{
   const u=String(url);
   if(u.endsWith("/copy?supportsAllDrives=true&fields=id,name")){assert.ok(u.includes(sourceId));return Response.json({id:copyId});}
   if(u.includes(":batchUpdate")){
     assert.ok(u.includes(copyId));assert.ok(!u.includes(sourceId));
     const b=JSON.parse(String(init?.body));assert.equal(b.writeControl.requiredRevisionId,"fixture-rev-"+step);
     writes.push("fixture-rev-"+step);step++;
     return Response.json({});
   }
   if(u.includes("drive/v3/files/")){
     const isCopy=u.includes(copyId);return Response.json({id:isCopy?copyId:sourceId,name:"Emoro General Tax Invoice",mimeType:"application/vnd.google-apps.document",trashed:false,shared:false,version:"42",parents:[isCopy?draftInvoiceFolder.emoro:parent]});
   }
   return Response.json(step===0?doc(full,blankHeader,0):step===1?doc(skeleton,blankHeader,1):step===2?doc(skeleton,filledHeader,2):step===3?doc(grown,filledHeader,3):doc(badFinal?skeleton:result,filledHeader,step));
 }) as typeof fetch;
 return {fetchImpl,writes};
}
test("catalogue writer only edits the newly copied verified template, every write revision-guarded",async()=>{
 const f=mock();
 const got=await writeCatalogueGeneralInvoiceCopy({plan,record,number:"EMB_INV_0999",customer:"Fictional customer",address:"Fictional address",narrative:{primaryObjective:"Fixture scope",tasks:[{label:"Fixture work",text:"Completed"}],recommendation:"",notesText:"",modules:invoiceModulesOff},token:"fixture",fetchImpl:f.fetchImpl,env:{}});
 assert.deepEqual(got,{docId:copyId,verifiedTable:true});
 assert.deepEqual(f.writes,["fixture-rev-0","fixture-rev-1","fixture-rev-2","fixture-rev-3"]);
});
test("catalogue writer fails closed on altered final amount table",async()=>{
 const f=mock(true);
 await assert.rejects(writeCatalogueGeneralInvoiceCopy({plan,record,number:"EMB_INV_0999",customer:"Fictional customer",address:"Fictional address",narrative:{primaryObjective:"Fixture scope",tasks:[],recommendation:"",notesText:"",modules:invoiceModulesOff},token:"fixture",fetchImpl:f.fetchImpl,env:{}}),/amount table/);
});

import {prepareCatalogueInvoicePdfProof} from "../src/lib/platform/invoices/catalogue-pdf-proof";
test("PDF proof binds reviewed source revision and exact amount text; rejects edit, wrong PDF or wrong bytes",async()=>{
 const source=doc(result,filledHeader,4);
 const bytes=new TextEncoder().encode("%PDF-1.7 fixture");
 const input={docId:copyId,snapshot:plan.snapshot,reviewHash:plan.reviewHash,read:async()=>source,exportOriginal:async()=>bytes,verifyIdentity:()=>{},extractPdfText:async()=>extractA9DocsText(source)};
 const proof=await prepareCatalogueInvoicePdfProof(input);
 assert.equal(proof.docId,copyId);assert.equal(proof.sourceRevision,"fixture-rev-4");assert.match(proof.pdfSha256,/^[a-f0-9]{64}$/);
 await assert.rejects(prepareCatalogueInvoicePdfProof({...input,extractPdfText:async()=>extractA9DocsText(source).replace("$396.00","$999.00")}),/does not exactly match/);
 let reads=0;
 await assert.rejects(prepareCatalogueInvoicePdfProof({...input,read:async()=>reads++===0?source:doc(result,filledHeader,5)}),/changed during PDF export/);
 await assert.rejects(prepareCatalogueInvoicePdfProof({...input,exportOriginal:async()=>new Uint8Array([1,2,3,4])}),/Invalid original PDF/);
});

test("retention uploads the exact verified bytes, reads them back and never trashes or re-exports",async()=>{
 const {retainCatalogueInvoicePdf,registerCatalogueInvoicePdf,claimCatalogueInvoicePdfRetention}=await import("../src/lib/platform/invoices/catalogue-pdf-retention");
 const {recentInvoiceFolder}=await import("../src/lib/platform/drive/quote-pdf");
 const {createHash}=await import("node:crypto");
 const pdf=new TextEncoder().encode("%PDF-1.7 retained fixture");
 const digest=createHash("sha256").update(pdf).digest("hex");
 const source={docId:"fixture-doc-123456",sourceRevision:"revision-one",sourceSha256:"a".repeat(64),reviewHash:"b".repeat(64),pdfSha256:digest,bytes:pdf};
 const folder=recentInvoiceFolder.emoro,fileName="EMB_INV_0001 fixture.pdf",id="fixture-pdf-123456";
 const meta={id,name:fileName,mimeType:"application/pdf",parents:[folder],trashed:false};
 const calls:string[]=[];let wrongBytes=false;let existing=false;
 const fake=async(url:RequestInfo|URL,init?:RequestInit)=>{
  const u=String(url);calls.push(`${init?.method??"GET"} ${u}`);
  if(u.includes("/upload/")){assert.ok(new TextDecoder().decode(init?.body as Uint8Array).includes(new TextDecoder().decode(pdf)));return Response.json(meta);}
  if(u.includes("alt=media"))return new Response(wrongBytes?"%PDF-WRONG":pdf);
  return Response.json({files:existing?[meta]:[]});
 };
 const input={token:"fixture",title:"EMB_INV_0001 fixture",business:"emoro" as const,number:"EMB_INV_0001",proof:source,fetchImpl:fake as typeof fetch};
 const proof=await retainCatalogueInvoicePdf(input);
 assert.equal(proof.pdfId,id);assert.equal(proof.pdfSha256,digest);assert.equal(calls.length,3);assert.ok(calls.every(c=>!c.includes("/export")&&!c.startsWith("PATCH")));
 existing=true;calls.length=0;assert.equal((await retainCatalogueInvoicePdf(input)).pdfId,id);assert.equal(calls.length,2);
 wrongBytes=true;await assert.rejects(()=>retainCatalogueInvoicePdf(input),/does not match/);
 await assert.rejects(()=>retainCatalogueInvoicePdf({...input,proof:{...source,pdfSha256:"c".repeat(64)}}),/bytes changed/);
 let params:unknown[]=[];let sql="";
 const query=async(s:string,p?:unknown[])=>{sql=s;params=p??[];return [{id:"fixture"}];};
 const {attachQueryTransaction}=await import("../src/lib/platform/invoices/query-transaction");
 attachQueryTransaction(query as never,async fn=>fn(query as never));
 const jobId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
 const claimId=await claimCatalogueInvoicePdfRetention(query as never,{business:"emoro",jobId,number:"EMB_INV_0001",proof:source});
 assert.match(sql,/cataloguePdfAttempt/);assert.equal(JSON.parse(String(params[0])).cataloguePdfAttempt.pdfSha256,digest);
 await registerCatalogueInvoicePdf(query as never,{business:"emoro",jobId,number:"EMB_INV_0001",proof,claimId});
 assert.match(sql,/status='draft'/);assert.match(sql,/reviewHash/);assert.match(sql,/coalesce\(sections->>'pdfId',''\)=''/);assert.equal(JSON.parse(String(params[0])).cataloguePdfProof.pdfSha256,digest);
 await assert.rejects(()=>registerCatalogueInvoicePdf((async()=>[]) as never,{business:"emoro",jobId:"fixture-job",number:"EMB_INV_0001",proof,claimId}),/exact draft/);
});

test("catalogue delivery readback trusts exact native registered PDF and original revision, not browser input",async()=>{
 const {createHash}=await import("node:crypto");
 const {readCatalogueReceiptProof,verifyCatalogueReceiptBytes,catalogueDeliveryEnabled}=await import("../src/lib/platform/invoices/catalogue-delivery-proof");
 const source=doc(result,filledHeader,4),bytes=new TextEncoder().encode("%PDF-fictional-original"),sha=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
 const pdfId="fictional-pdf-id",pdfUrl="https://drive.google.com/file/d/"+pdfId+"/view",number="EMB_INV_0999",invoiceId="fictional-reservation";
 const proof={docId:copyId,reviewHash:plan.reviewHash,sourceRevision:source.revisionId,sourceSha256:sha(extractA9DocsText(source)),pdfSha256:sha(bytes),pdfId,pdfUrl};
 const sections={docId:copyId,pdfId,cataloguePricing:{state:"registered",identity:plan.identity,snapshot:plan.snapshot,reviewHash:plan.reviewHash},cataloguePdfProof:proof,cataloguePdfAttempt:{...proof,state:"registered"}};
 let wrongPointer=false;
 const query=(async(sql:string)=>sql.includes("SELECT number,business,job_id,sections")?[{number,business:"emoro",job_id:identity.jobId,sections}]:sql.includes("SELECT b.id::text AS id,b.sections")?[{id:invoiceId,sections}]:sql.includes("SELECT label,external_id,url,business")?[{label:"general_doc",business:"emoro",external_id:copyId,url:"https://docs.google.com/document/d/"+copyId},{label:"final_pdf",business:"emoro",external_id:wrongPointer?"other-pdf":pdfId,url:pdfUrl}]:[]) as never;
 const ref={business:"emoro" as const,jobId:identity.jobId,number};
 const expected=await readCatalogueReceiptProof(query,ref);assert.ok(expected);assert.equal(expected.pdfSha256,sha(bytes));assert.equal(expected.amountInc,"396.00");
 await verifyCatalogueReceiptBytes(query,ref,expected,bytes,source);
 await assert.rejects(verifyCatalogueReceiptBytes(query,ref,expected,new TextEncoder().encode("%PDF-wrong"),source),/changed/);
 await assert.rejects(verifyCatalogueReceiptBytes(query,ref,expected,bytes,{...source,revisionId:"other"}),/changed/);
 wrongPointer=true;await assert.rejects(readCatalogueReceiptProof(query,ref),/pointers changed/);
 assert.equal(catalogueDeliveryEnabled({PLATFORM_SERVICE_PRICE_LIBRARY_DOCUMENTS_LIVE:"1"}),false);
});
