import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { prepareVerifiedInvoiceReportBundle, verifyReviewedInvoiceReportBundle, type VerifiedInvoiceBundleSource } from "@/lib/platform/reports/plumbing/verified-invoice-bundle";
import { sha256PdfBytes } from "@/lib/platform/reports/plumbing/pdf";
import { createMemoryDurableAttachmentStore, readVerifiedDualAttachments } from "@/lib/platform/gmail-production/attachment-store";
import { deliverInvoiceEmail } from "@/lib/platform/billing/invoice-send";
import { emptyPlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { DUAL_PDF_BUNDLE_MAX_BYTES } from "@/lib/platform/reports/plumbing/bundle";

const now = new Date("2026-12-31T01:00:00.000Z");
const jobId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
async function source(): Promise<VerifiedInvoiceBundleSource> {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic test invoice — no customer data".replace("—","-"));
  const taxPdf = await pdf.save();
  return {orgId:"oro",business:"emporo",jobId,invoiceId:"invoice-review-fixture",printedInvoiceNumber:"EMP_INV_9999_F",version:"1",address:"99 Example Street",agencyCompanyName:"Example Agency",recipient:"pm@example.invalid",taxPdf,taxSha256:sha256PdfBytes(taxPdf)};
}
function draft(patch: Record<string, unknown> = {}) {
  return {
    ...emptyPlumbingReportDraft(now), orgId:"oro",billingEntity:"emporo",jobId,propertySummary:"99 Example Street",agencyCompanyName:"Example Agency",
    inspectionDate:"2026-12-30",findingsSummary:"Fixture: observed a loose seal.",workCompleted:"Fixture: replaced seal.",
    selectedModules:["leak_investigation","recommendations_compliance"],sections:{leak_investigation:{investigationNotes:"Fixture: visually inspected sink only.",meterPressureIsolation:"Not tested.",moistureFindings:"Not measured."}},
    checkResults:{leak_investigation:{investigationNotes:"observed",meterPressureIsolation:"not_tested",moistureFindings:"not_tested"},recommendations_compliance:{verification:"satisfactory",handover:"satisfactory"}},...patch,
  };
}

test("bound companion uses the actual original invoice bytes and verified separate report, never a zero-value stand-in", async () => {
  const invoice=await source();
  const plan=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft()},now);
  assert.equal(plan.ok,true);
  if(!plan.ok) return;
  assert.equal(plan.liveSend,false);
  assert.equal(plan.writesDatabase,false);
  assert.equal(plan.attachments.length,2);
  assert.deepEqual(plan.attachments[0]?.content,Buffer.from(invoice.taxPdf));
  assert.equal(plan.attachments[0]?.sha256,invoice.taxSha256);
  assert.equal(plan.reportNumber,"EMP_RPT_9999_F");
  assert.equal(plan.attachments[1]?.filename,"EMP_RPT_9999_F_Plumbing_Report.pdf");
  assert.notEqual(plan.attachments[1]?.sha256,invoice.taxSha256);
  assert.equal(plan.reviewHash.length,64);
  const store=createMemoryDurableAttachmentStore();
  for(const attachment of plan.attachments) await store.put({...attachment,business:invoice.business,orgId:invoice.orgId});
  const recovered=await readVerifiedDualAttachments({store,orgId:invoice.orgId,business:invoice.business,storeKey:plan.attachments[0]!.storeKey,taxSha256:plan.attachments[0]!.sha256,companionSha256:plan.attachments[1]!.sha256});
  assert.equal(recovered.ok,true);
  if(!recovered.ok) return;
  let count=0;
  const delivered=await deliverInvoiceEmail({testJob:true,confirm:true,alreadySent:false,subject:"Synthetic",text:"Synthetic",pdf:recovered.tax.content,filename:recovered.tax.filename,companionPdf:recovered.companion.content,companionFilename:recovered.companion.filename,send:async(message)=>{count++;assert.equal(message.attachments.length,2);assert.deepEqual(message.attachments[0]?.content,Buffer.from(invoice.taxPdf));assert.equal(sha256PdfBytes(message.attachments[1]!.content),plan.attachments[1]!.sha256);return true;}});
  assert.equal(delivered.sent,true); // Only injected memory callback, no real transport.
  assert.equal(count,1);
  const changed=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft({findingsSummary:"Fixture: new finding."})},now);
  assert.ok(changed.ok && changed.reviewHash!==plan.reviewHash);
});

test("report identity mismatch or missing evidence refuses the whole pair rather than silently sending invoice only",async()=>{
  const invoice=await source();
  for(const patch of [{orgId:"other"},{billingEntity:"emoro"},{jobId:"other"},{propertySummary:"Different address"},{agencyCompanyName:"Other Agency"},{inspectionDate:"2026-02-30"},{inspectionDate:"2027-01-01"},{findingsSummary:""},{workCompleted:""},{trade:"handyman",explicitFormalOverride:false}]){
    const plan=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft(patch)},now);
    assert.equal(plan.ok,false,JSON.stringify(patch));
  }
  const {defaultModuleSections}=await import("@/lib/platform/reports/plumbing/modules");
  const stock={sections:defaultModuleSections()};
  const fake=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft({sections:stock.sections})},now);
  assert.deepEqual(fake, {ok:false,reason:"report_template_text_unreviewed",liveSend:false,writesDatabase:false});
});

test("wrong hash, invalid PDF, empty file, oversized file and wrong invoice brand fail closed",async()=>{
  const invoice=await source();
  for(const patch of [{taxSha256:"a".repeat(64)},{taxPdf:new Uint8Array()},{taxPdf:Buffer.from("%PDF-1.4 not a PDF"),taxSha256:sha256PdfBytes(Buffer.from("%PDF-1.4 not a PDF"))},{taxPdf:new Uint8Array(DUAL_PDF_BUNDLE_MAX_BYTES+1)},{printedInvoiceNumber:"EMB_INV_9999"}]){
    const plan=await prepareVerifiedInvoiceReportBundle({...invoice,...patch},{mode:"invoice_only"},now);
    assert.equal(plan.ok,false);
  }
});

test("explicit invoice-only choice preserves current one attachment workflow without a phantom report",async()=>{
  const invoice=await source();
  const plan=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_only"},now);
  assert.equal(plan.ok,true);
  if(!plan.ok)return;
  assert.equal(plan.attachments.length,1);
  assert.equal(plan.reportNumber,"");
  assert.deepEqual(plan.attachments[0]?.content,Buffer.from(invoice.taxPdf));
});

test("source adapter accepts only registered PDF ID from a matching unsent invoice and derives stage number once", async()=>{
  const {readVerifiedInvoiceReportSource}=await import("@/lib/platform/reports/plumbing/verified-invoice-source");
  const invoice=await source();
  const request={business:"emporo" as const,jobId,invoiceNumber:"EMP_INV_9999"};
  const calls:string[]=[];
  const auth={orgId:"oro",business:"emporo" as const,jobId,invoiceId:"invoice-review-fixture",invoiceNumber:request.invoiceNumber,liveVersion:"1",alreadySent:false,inactive:false};
  const payment={id:auth.invoiceId,paidAt:"",sent:false,pdfId:"synthetic_registered_pdf_id",invoiceType:"final"};
  const job={business:"emporo" as const,jobId,address:invoice.address,customer:invoice.agencyCompanyName,pmEmail:invoice.recipient};
  const deps={
    readAuthority:async()=>auth,
    readPayment:async()=>payment,
    readJob:async()=>job,
    readStoredPdf:async(id:string)=>{calls.push(id);return invoice.taxPdf;},
  };
  const loaded=await readVerifiedInvoiceReportSource({...request, pdfUrl:"https://example.invalid/not-authoritative"} as typeof request,deps);
  assert.ok(loaded.ok && loaded.source.printedInvoiceNumber==="EMP_INV_9999_F");
  assert.deepEqual(calls,["synthetic_registered_pdf_id"]);
  assert.equal((await readVerifiedInvoiceReportSource(request,{...deps,readPayment:async()=>({...payment,id:"wrong-id"})})).ok,false);
  assert.equal((await readVerifiedInvoiceReportSource(request,{...deps,readPayment:async()=>({...payment,pdfId:"https://example.invalid/not-authoritative"})})).ok,false);
  assert.equal((await readVerifiedInvoiceReportSource(request,{...deps,readAuthority:async()=>({...auth,alreadySent:true})})).ok,false);
  assert.equal((await readVerifiedInvoiceReportSource(request,{...deps,readJob:async()=>({...job,business:"emoro"})})).ok,false);
  assert.equal(calls.length,1);
});

test("send-time review proof rejects stale version, report edits or recipient drift; no implicit email", async()=>{
  const invoice=await source();
  const selection={mode:"invoice_and_report" as const,draft:draft()};
  const plan=await prepareVerifiedInvoiceReportBundle(invoice,selection,now);
  assert.ok(plan.ok);
  if(!plan.ok)return;
  const reviewed={loadSource:async()=>invoice,selection,expectedReviewHash:plan.reviewHash,confirmed:true,now};
  assert.equal((await verifyReviewedInvoiceReportBundle(reviewed)).ok,true);
  for(const patch of [{version:"2"},{recipient:"other@example.invalid"},{address:"Different address"}]){
    assert.equal((await verifyReviewedInvoiceReportBundle({...reviewed,loadSource:async()=>({...invoice,...patch})})).ok,false);
  }
  assert.equal((await verifyReviewedInvoiceReportBundle({...reviewed,selection:{mode:"invoice_and_report",draft:draft({workCompleted:"Different work"})}})).ok,false);
  assert.equal((await verifyReviewedInvoiceReportBundle({...reviewed,confirmed:false})).ok,false);
});

test("new report editor fields and missing-field normalized previews never assert template checks were performed", async()=>{
  const {blankPlumbingReportEditorDraft,parsePlumbingReportDraft}=await import("@/lib/platform/reports/plumbing/draft");
  const {buildPrintablePlumbingReport}=await import("@/lib/platform/reports/plumbing/printable");
  const blank=blankPlumbingReportEditorDraft(now);
  assert.equal(blank.sections.leak_investigation?.meterPressureIsolation,"");
  assert.deepEqual(blank.selectedModules,["recommendations_compliance"]);
  const preview=buildPrintablePlumbingReport(parsePlumbingReportDraft({...blank,selectedModules:["leak_investigation"],sections:{}} ,now));
  const leak=preview.sections.find(section=>section.moduleId==="leak_investigation");
  assert.ok(leak?.fields.every(field=>field.value==="Not recorded"));
});

test("registered Drive PDF reader enforces correct brand folder, bounded bytes and no redirects", async()=>{
  const {readBoundInvoicePdf}=await import("@/lib/platform/reports/plumbing/real-invoice-report-source");
  const {recentInvoiceFolder}=await import("@/lib/platform/drive/quote-pdf");
  const invoice=await source();
  const fileId="synthetic_registered_pdf_id";
  const calls:{url:string;method:string;redirect:string}[]=[];
  const mock=(brand:"emoro"|"emporo", bytes=invoice.taxPdf)=>async (request:RequestInfo|URL, init?:RequestInit)=>{
    const url=String(request);
    calls.push({url,method:init?.method??"",redirect:init?.redirect??""});
    if(url.includes("fields="))return Response.json({id:fileId,mimeType:"application/pdf",size:String(invoice.taxPdf.byteLength),parents:[recentInvoiceFolder[brand]],trashed:false});
    return new Response(Buffer.from(bytes),{headers:{"content-type":"application/pdf"}});
  };
  const input={token:"synthetic-placeholder",business:"emporo" as const,fileId,maxBytes:1024*1024,fetchImpl:mock("emporo") as typeof fetch};
  assert.deepEqual(await readBoundInvoicePdf(input),Buffer.from(invoice.taxPdf));
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.method==="GET"&&call.redirect==="error"&&call.url.startsWith("https://www.googleapis.com/drive/v3/files/")));
  assert.equal(await readBoundInvoicePdf({...input,fetchImpl:mock("emoro") as typeof fetch}),null);
  assert.equal(calls.length,3);
  assert.equal(await readBoundInvoicePdf({...input,maxBytes:4}),null);
  assert.equal(await readBoundInvoicePdf({...input,fetchImpl:mock("emporo",new Uint8Array(invoice.taxPdf.byteLength+1)) as typeof fetch}),null);
});

// Tiny synthetic images, never real customer photos.
const photoFixtureA=Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDziiiivbPCP//Z","base64");
const photoFixtureB=Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDiqKKK+ePWP//Z","base64");

test("verified report photo selection embeds bytes, binds replacement to review, and never treats unverified captions as images",async()=>{
 const invoice=await source(),fileId="fixturephoto1001";
 const selected=draft({photos:[{id:"photo-1",fileId,caption:"Synthetic evidence",evidenceNote:"",moduleId:"leak_investigation"}]});
 const selection={mode:"invoice_and_report" as const,draft:selected};
 expectReason(await prepareVerifiedInvoiceReportBundle(invoice,selection,now),"report_photo_unverified");
 const load=(bytes:Buffer)=>async(ids:readonly string[])=>{assert.deepEqual(ids,[fileId]);return [{fileId,bytes,side:"before" as const,location:"Fixture / Bathroom"}]};
 const first=await prepareVerifiedInvoiceReportBundle(invoice,selection,now,load(photoFixtureA));
 assert.ok(first.ok,first.ok?"":first.reason);if(!first.ok)return;
 const second=await prepareVerifiedInvoiceReportBundle(invoice,selection,now,load(photoFixtureB));
 assert.ok(second.ok);if(!second.ok)return;
 assert.notEqual(first.reviewHash,second.reviewHash);
 assert.notEqual(first.attachments[1].sha256,second.attachments[1].sha256);
 assert.deepEqual(first.attachments[0].content,second.attachments[0].content);
 const invalid=await verifyReviewedInvoiceReportBundle({loadSource:async()=>invoice,selection,expectedReviewHash:first.reviewHash,confirmed:true,now,resolvePhotos:load(photoFixtureB)});
 expectReason(invalid,"review_changed");
 expectReason(await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft({outcome:"rectified",checkResults:{leak_investigation:{investigationNotes:"issue_noted"}}})},now),"report_outcome_conflict");
});
function expectReason(value:Awaited<ReturnType<typeof prepareVerifiedInvoiceReportBundle>>,reason:string){assert.ok(!value.ok&&value.reason===reason,JSON.stringify(value))}

test("unreviewed selected checks, omitted closeout and undocumented observed defects block the actual companion pair",async()=>{
 const invoice=await source();
 for(const patch of [
  {checkResults:{}},
  {selectedModules:["leak_investigation"]},
  {checkResults:{leak_investigation:{investigationNotes:"observed",meterPressureIsolation:"not_tested",moistureFindings:"not_tested"},recommendations_compliance:{verification:"not_tested"}}},
  {sections:{leak_investigation:{investigationNotes:"Not recorded"}}},
 ]){
  expectReason(await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft(patch)},now),"report_checklist_incomplete");
 }
 const result=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:draft({checkResults:{leak_investigation:{investigationNotes:"not_accessed",meterPressureIsolation:"not_tested",moistureFindings:"not_applicable"},recommendations_compliance:{verification:"not_applicable",handover:"not_accessed"}}})},now);
 assert.ok(result.ok,"Explicit limitations must not prevent issuing an honest assessment");
});

test("two location records preserve units, verified photo links and review identity without permitting orphan evidence",async()=>{
 const invoice=await source(),id1="fixturephoto1001",id2="fixturephoto1002";
 const one={id:"room-a",moduleId:"leak_investigation",level:"Ground floor",area:"Kitchen",element:"Sink",observation:"Fixture water mark",result:"observed",measurementKind:"other",measurements:{length:"150"},noPhotoReason:""};
 const two={id:"room-b",moduleId:"leak_investigation",level:"First floor",area:"Ensuite",element:"Tile",observation:"Fixture crack",result:"observed",measurementKind:"crack",measurements:{length:"25",width:"0.5"},noPhotoReason:""};
 const photos=[{id:"p1",fileId:id1,caption:"Fixture one",evidenceNote:"",moduleId:"leak_investigation",locationRecordId:"room-a"},{id:"p2",fileId:id2,caption:"Fixture two",evidenceNote:"",moduleId:"leak_investigation",locationRecordId:"room-b"}];
 const selected=draft({locationDetails:[one,two],photos});
 const load=async(ids:readonly string[])=>{assert.deepEqual(ids,[id1,id2]);return [{fileId:id1,bytes:photoFixtureA,side:"before" as const,location:"Ground floor / Kitchen"},{fileId:id2,bytes:photoFixtureB,side:"before" as const,location:"First floor / Ensuite"}]};
 const pair=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:selected},now,load);
 assert.ok(pair.ok,pair.ok?"":pair.reason);if(!pair.ok)return;
 const pdfjs=await import("pdfjs-dist/legacy/build/pdf.mjs");
 const doc=await pdfjs.getDocument({data:new Uint8Array(pair.attachments[1].content)}).promise;
 let text="";for(let i=1;i<=doc.numPages;i++){const page=await doc.getPage(i);text+=(await page.getTextContent()).items.map(item=>"str" in item?item.str:"").join(" ")+"\n";}
 for(const snippet of ["Ground floor / Kitchen","First floor / Ensuite","Length: 150 mm (approx.)","Crack width: 0.5 mm (approx.)","Linked record 1: Ground floor / Kitchen / Sink","Linked record 2: First floor / Ensuite / Tile"])assert.ok(text.includes(snippet),snippet);
 const edited=await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:{...selected,locationDetails:[one,{...two,measurements:{width:"0.7"}}]}},now,load);
 assert.ok(edited.ok&&edited.reviewHash!==pair.reviewHash);
 expectReason(await prepareVerifiedInvoiceReportBundle(invoice,{mode:"invoice_and_report",draft:{...selected,photos:[photos[0],{...photos[1],locationRecordId:"room-a"}]}},now,load),"report_location_incomplete");
});
