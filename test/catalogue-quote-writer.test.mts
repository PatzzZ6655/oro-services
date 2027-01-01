import {test} from "node:test";
import assert from "node:assert/strict";
import {invoiceEditorEntity} from "@/lib/platform/invoices/editor/entities";
import {quoteWordTemplate,quoteWordFolder,quoteWordFileName} from "@/lib/platform/drive/quote-word";
import {verifyCatalogueQuoteTemplate,writeCatalogueQuoteCopy} from "@/lib/platform/drive/catalogue-quote";
import {initialServiceVersions} from "@/lib/platform/service-catalogue/library";
import {reviewLibraryPrice} from "@/lib/platform/service-catalogue/library-review";
import {prepareCatalogueDocument} from "@/lib/platform/service-catalogue/document-preflight";
import {readStoredCatalogueDraft} from "@/lib/platform/service-catalogue/stored-document";
const identity={orgId:"oro",business:"emoro" as const,jobId:"a".repeat(32),documentKind:"quote" as const,asOf:"2027-01-01"};
const selection={orgId:"oro",billingEntity:"emoro" as const,asOf:identity.asOf,attendances:[{attendanceId:"fixture",serviceIds:["emb-handy-general-labour"],handymanMinutes:60}],items:[],custom:[]};
const review=reviewLibraryPrice(identity,selection,initialServiceVersions),plan=prepareCatalogueDocument({identity,selection,reviewHash:review.reviewHash,quotePricing:"one"},initialServiceVersions,{quotes:0,invoices:0,other:0});
const entity=invoiceEditorEntity("emoro"),templateId=quoteWordTemplate.emoro.one,copyId="fixture-quote-copy",number="EMB_Q_0999",customer="Fictional Agency",address="99 Fictional Road",scope="Repair fictional shelving.";
const name=quoteWordFileName("emoro",number,address,identity.asOf);
const blank=["QUOTATION",`ABN: ${entity.abn} | Email: ${entity.email}`,"QUOTATION DETAILS","customer_name","Property Address: property_address","Quote No: quote_number","Date Issued: issue_date","Valid Until: valid_until","SERVICE OVERVIEW","{{service_overview}}","SCOPE OF WORKS","{{work_item_1_title}}","{{work_item_1_desc}}","INCLUSIONS","Standard work","PRICING","Estimated Total (excl. GST): $ stimated_total","Estimated Total (incl. GST): $ Amount_estimate","PAYMENT SCHEDULE","Deposit $ {{deposit_amount_inc_gst}}","Final Payment $ {{final_payment_inc_gst}}","QUALITY ASSURANCE","Verified work","NOTES","{{job_specific_note_3}}"].join("\n");
function mock(tamper=false){
 let text=blank,rev=0,writes=0,copies=0;
 const fetchImpl=(async(url,init)=>{
  const u=String(url),isTemplate=u.includes(templateId);
  if(u.includes("/copy?")){assert.ok(isTemplate);copies++;return Response.json({id:copyId,name});}
  if(u.includes(":batchUpdate")){assert.ok(u.includes(copyId)&&!isTemplate);const b=JSON.parse(String(init?.body));assert.equal(b.writeControl.requiredRevisionId,"fixture-rev-"+rev);for(const r of b.requests){const x=r.replaceAllText;if(x)text=text.split(x.containsText.text).join(x.replaceText);}rev++;writes++;if(tamper)text=text.replace("Estimated Total (incl. GST): $ 110","Estimated Total (incl. GST): $ 111");return Response.json({});}
  if(u.includes("drive/v3/files/"))return Response.json({id:isTemplate?templateId:copyId,name:isTemplate?"Fixture original":name,mimeType:"application/vnd.google-apps.document",trashed:false,parents:isTemplate?["fictional-template-folder"]:[quoteWordFolder.emoro],version:"42"});
  if(u.includes("docs.googleapis.com"))return Response.json({documentId:isTemplate?templateId:copyId,title:isTemplate?"Fixture original":name,revisionId:"fixture-rev-"+(isTemplate?0:rev),body:{content:(isTemplate?blank:text).split("\n").map(content=>({paragraph:{elements:[{textRun:{content:content+"\n"}}]}}))}});
  throw Error("Unapproved provider method");
 }) as typeof fetch;
 return {fetchImpl,counts:()=>[copies,writes]};
}
const args={plan,number,scope,customer,address,recipientEmail:"fixture@example.invalid",token:"fixture-token",now:new Date("2027-01-01T00:00:00Z")};
test("catalogue quotation fills only verified native copy with a frozen itemised source",async()=>{
 const f=mock(),template=await verifyCatalogueQuoteTemplate({token:args.token,business:"emoro",fetchImpl:f.fetchImpl});
 const result=await writeCatalogueQuoteCopy({...args,template,fetchImpl:f.fetchImpl});
 assert.deepEqual(f.counts(),[1,1]);assert.equal(result.docId,copyId);assert.match(result.source.sourceSha256,/^[a-f0-9]{64}$/);assert.equal(result.source.sourceRevision,"fixture-rev-1");
 const stored={number,business:"emoro",job_id:identity.jobId,sections:{docId:copyId,cataloguePricing:{state:"registered",identity,...review},catalogueQuoteSource:result.source}};
 const ref={business:"emoro" as const,jobId:identity.jobId,number,docId:copyId,kind:"quote" as const};
 assert.deepEqual((await readStoredCatalogueDraft((async()=>[stored]) as never,ref))?.quoteSource,result.source);
 await assert.rejects(readStoredCatalogueDraft((async()=>[{...stored,sections:{...stored.sections,catalogueQuoteSource:null}}]) as never,ref),/proof/);
});
test("changed quotation amount cannot become a registered source",async()=>{
 const f=mock(true),template=await verifyCatalogueQuoteTemplate({token:args.token,business:"emoro",fetchImpl:f.fetchImpl});
 await assert.rejects(writeCatalogueQuoteCopy({...args,template,fetchImpl:f.fetchImpl}),/formal quotation|reviewed price/);
 assert.deepEqual(f.counts(),[1,1]);
});
