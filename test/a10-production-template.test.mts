import assert from "node:assert/strict";
import test from "node:test";
import { invoiceTemplates, draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";
import { A9_V4_COPY_MAPPING } from "@/lib/platform/invoices/a9-v4-copy-registry";
import { FENCE_TEMPLATE_ID, A8_V4_KINDS } from "@/lib/platform/invoices/native-v4-ids";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { createTestGeneralInvoice } from "@/lib/platform/drive/invoice-template";
import { freezeA10CandidateManifest, a10PostFillLayoutEdits, A10_TEMPLATE_FLAG, A10_TEMPLATE_MANIFEST, A10_TEMPLATE_MANIFEST_SHA, a10Sha256, assertA10BlankTemplateText, parseA10Manifest, selectA10Template, verifyA10DraftCopy, verifyA10Template, type A10Template } from "@/lib/platform/invoices/a10-production-template";

const brands = ["emoro","emporo"] as const;
function blank(record: Pick<A10Template,"business"|"kind">): string {
  const entity = invoiceEditorEntity(record.business);
  const extra = record.kind === "deposit"
    ? "30 days from invoice date. Once the deposit has been received, we will arrange material procurement and allocate the required tradespeople."
    : "";
  return [
    entity.tradingName, entity.abn, entity.bank.bsb, entity.bank.accountNumber, "Terms",
    "customer_name client_name property_address invoice_number invoice_date due_date labour_amount materials_amount subtotal_ex_gst gst_amount total_inc_gst",
    "job_description tasks_completed deposit_paid_ex_gst balance_ex_gst gst_on_balance balance_due_inc_gst scope_area project_total_excl project_total_incl deposit_excl gst_on_deposit deposit_total_incl balance_incl",
    "project_total_ex_gst project_gst project_total_inc_gst amount_due_now_inc_gst",
    ...[1,2,3,4].flatMap(index => ["ex_gst","gst","inc_gst","status"].map(suffix => "stage" + index + "_" + suffix)), extra,
  ].join("\n");
}
function rows(): A10Template[] {
  return brands.flatMap(business => A8_V4_KINDS.map(kind => ({
    business,kind,docId: `new-v4-document-${business}-${kind}`,originalId: invoiceTemplates[business][kind],
    parentId: `new-private-production-folder-${business}`,driveVersion:"42",textSha256:a10Sha256(blank({business,kind})),
  })));
}
function vars(templates = rows()) {
  const raw = JSON.stringify({schema:"oro-a10-v1",templates});
  return {[A10_TEMPLATE_FLAG]:"1",[A10_TEMPLATE_MANIFEST]:raw,[A10_TEMPLATE_MANIFEST_SHA]:a10Sha256(raw)};
}
function snapshot(id: string, text: string): unknown {
  return {documentId:id,revisionId:"revision-fixture",body:{content:[{paragraph:{elements:[{textRun:{content:text}}]}}]}};
}
const r = rows()[0]!;
const copyId = "new-invoice-draft-id-123";
function fakeDocs(input: { drift?: boolean; wrongParent?: boolean; wrongText?: boolean; copyId?: string; sourceUnavailable?: boolean } = {}) {
  let sourceReads = 0;
  const calls: Array<{url:string;method:string}> = [];
  const fetchImpl = (async (url, init) => {
    const target = String(url);
    const method = init?.method ?? "GET";
    calls.push({url:target,method});
    if (target.includes("/copy")) return Response.json({id:input.copyId ?? copyId});
    if (target.includes(":batchUpdate")) return Response.json({});
    if (target.includes("drive/v3/files/")) {
      const isCopy = target.includes(copyId);
      if (!isCopy) sourceReads++;
      if (input.sourceUnavailable && !isCopy) return new Response("",{status:403});
      return Response.json({
        id:isCopy?copyId:r.docId,name:"Emoro General Tax Invoice",mimeType:"application/vnd.google-apps.document",trashed:false,shared:false,
        version:input.drift && sourceReads>1?"43":"42",
        parents:[input.wrongParent?"untrusted-folder-id":isCopy?draftInvoiceFolder.emoro:r.parentId],
      });
    }
    return Response.json(snapshot(target.includes(copyId)?copyId:r.docId,input.wrongText?"SYNTH-EMB-GEN-001":blank(r)));
  }) as typeof fetch;
  return {fetchImpl,calls};
}

test("A10 defaults to original template, test copies always remain legacy, and Fence is not implicitly enabled",()=>{
  for(const row of rows()) {
    assert.deepEqual(selectA10Template({business:row.business,kind:row.kind,realInvoice:true,env:{}}),{mode:"legacy",docId:row.originalId});
    assert.deepEqual(selectA10Template({business:row.business,kind:row.kind,realInvoice:false,env:vars()}),{mode:"legacy",docId:row.originalId});
    assert.deepEqual(selectA10Template({business:row.business,kind:row.kind,realInvoice:true,env:vars()}),{mode:"v4",docId:row.docId,template:row});
    assertA10BlankTemplateText(row,blank(row));
  }
  assert.equal(selectA10Template({business:"emoro",kind:"fence",realInvoice:true,env:vars()}).mode,"blocked");
});
test("A10 manifest refuses incomplete, incorrect digest, swapped brand source, duplicate or protected IDs",()=>{
  assert.equal(parseA10Manifest(vars(rows().slice(1))),null);
  assert.equal(parseA10Manifest({...vars(),[A10_TEMPLATE_MANIFEST_SHA]:"0".repeat(64)}),null);
  for(const v of [
    {...r,originalId:invoiceTemplates.emporo.general},
    {...r,docId:invoiceTemplates.emoro.general},
    {...r,docId:FENCE_TEMPLATE_ID},
    {...r,docId:A9_V4_COPY_MAPPING.emoro.general},
    {...r,docId:rows()[1]!.docId},
    {...r,parentId:rows()[5]!.parentId},
  ]) assert.equal(parseA10Manifest(vars([v,...rows().slice(1)])),null);
  assert.equal(selectA10Template({business:r.business,kind:r.kind,realInvoice:true,env:{[A10_TEMPLATE_FLAG]:"1"}}).mode,"blocked");
});
test("A10 verifies a blank copy against brand, actual digest and deposit terms",()=>{
  assert.throws(()=>assertA10BlankTemplateText(r,blank({...r,business:"emporo"})),/identity/);
  const filled=blank(r)+"\nSYNTH-EMB-GEN-001";
  assert.throws(()=>assertA10BlankTemplateText({...r,textSha256:a10Sha256(filled)},filled),/blank/);
  const deposit=rows().find(v=>v.kind==="deposit")!;
  const wrong=blank(deposit).replace("30 days","7 days");
  assert.throws(()=>assertA10BlankTemplateText({...deposit,textSha256:a10Sha256(wrong)},wrong),/deposit/);
});
test("A10 verifies fresh version and copy in expected draft folder, with only GET reads",async()=>{
  const {fetchImpl,calls}=fakeDocs();
  await verifyA10Template(r,"fake",fetchImpl);
  await verifyA10DraftCopy({record:r,docId:copyId,expectedParentId:draftInvoiceFolder.emoro,token:"fake",fetchImpl,env:vars()});
  assert.equal(calls.every(x=>x.method==="GET"),true);
  for(const options of [{drift:true},{wrongParent:true},{wrongText:true},{sourceUnavailable:true}]) {
    await assert.rejects(verifyA10Template(r,"fake",fakeDocs(options).fetchImpl));
  }
  await assert.rejects(verifyA10DraftCopy({record:r,docId:r.docId,expectedParentId:draftInvoiceFolder.emoro,token:"fake",fetchImpl,env:vars()}),/identity/);
});
function createInput(fetchImpl:typeof fetch, env:object=vars()) {
  return {business:"emoro" as const,jobId:"isolated-test-job",title:"Fake job",address:"Fake street",customerName:"Fake customer",invoiceNumber:"EMB_INV_0999",liveNumber:"EMB_INV_0999",type:"general",primaryObjective:"Synthetic work",tasks:[],recommendation:"",notesMode:"remove",notesText:"",amountEx:"100",token:"fake",query:null,branchId:"",env,fetchImpl};
}
test("A10 draft creation integrates verified V4 copy and never edits the template",async()=>{
  const {fetchImpl,calls}=fakeDocs();
  const result=await createTestGeneralInvoice(createInput(fetchImpl));
  assert.equal(result.status,200);
  assert.ok(calls.filter(x=>x.url.includes(":batchUpdate")).length>0);
  assert.equal(calls.filter(x=>x.url.includes(":batchUpdate")).every(x=>x.url.includes(copyId)),true);
  assert.equal(calls.filter(x=>x.url.includes("/copy")).length,1);
  assert.equal(calls.find(x=>x.url.includes("/copy"))?.url.includes(r.docId),true);
});
test("A10 wrong live template or protected copy fails without writing or registering an invoice",async()=>{
  for(const options of [{wrongText:true},{sourceUnavailable:true},{drift:true},{copyId:FENCE_TEMPLATE_ID}]) {
    const {fetchImpl,calls}=fakeDocs(options);
    const result=await createTestGeneralInvoice(createInput(fetchImpl));
    assert.ok(result.status>=400);
    assert.equal(calls.some(x=>x.url.includes(":batchUpdate")),false);
  }
  const {fetchImpl,calls}=fakeDocs();
  assert.equal((await createTestGeneralInvoice(createInput(fetchImpl,{[A10_TEMPLATE_FLAG]:"1"}))).status,503);
  assert.equal(calls.length,0);
});

test("A10 valid Price List token requires separately pinned matching proof manifest; rotation blocks old QR",()=>{
  const env=vars();
  assert.equal(selectA10Template({business:"emoro",kind:"general",realInvoice:true,env:{...env,PRICE_LIST_TOKEN:"isolated_valid_token_12345"}}).mode,"blocked");
  const rowsWithQr=rows().map(row=>({...row,priceListQr:row.kind==="general"||row.kind==="final"}));
  const raw=JSON.stringify({schema:"oro-a10-v1",templates:rowsWithQr,priceListTokenSha256:a10Sha256("isolated_valid_token_12345")});
  const ready={...env,PRICE_LIST_TOKEN:"isolated_valid_token_12345",[A10_TEMPLATE_MANIFEST]:raw,[A10_TEMPLATE_MANIFEST_SHA]:a10Sha256(raw)};
  assert.equal(parseA10Manifest(ready)?.length,10);
  assert.equal(parseA10Manifest({...ready,PRICE_LIST_TOKEN:"rotated_valid_token_67890"}),null);
  assert.equal(parseA10Manifest({...ready,PRICE_LIST_TOKEN:""}),null);
});
test("A10 layout compacts only redundant blank paragraphs and uses actual Docs row-style schema",()=>{
  const paragraph=(i:number,content:string)=>({startIndex:i,endIndex:i+content.length,paragraph:{elements:[{textRun:{content}}]}});
  const layout=a10PostFillLayoutEdits({body:{content:[paragraph(1,"\n"),paragraph(2,"\n"),paragraph(3,"\n"),{startIndex:4,table:{tableRows:[{tableCells:[{content:[paragraph(5,"PAYMENT TERMS\n")]}]},{tableCells:[{content:[paragraph(20,"Bank details\n")]}]}]}},paragraph(33,"\n")]}});
  assert.ok(layout.some(x=>"updateTableRowStyle" in x));
  assert.equal(layout.some(x=>"deleteContentRange" in x),false);
});

test("A10 read-only freeze checks every reviewed modified time and outputs actual versions",async()=>{
  const candidates=rows();
  const modified="2026-12-29T03:49:00.000Z";
  const rawSkeleton=JSON.stringify({schema:"oro-a10-v1",priceListTokenSha256:"",templates:candidates.map(v=>({...v,driveVersion:null,modifiedTime:modified}))});
  const fetchImpl=(async(url,init)=>{
    assert.equal(init?.method,"GET");
    const u=String(url);
    const row=candidates.find(v=>u.includes(v.docId))!;
    assert.ok(row);
    if (u.includes("/drive/v3/files/")) return Response.json({id:row.docId,mimeType:"application/vnd.google-apps.document",name:row.business+" "+(row.kind==="stage1"?"Stage 1":row.kind==="stage2"?"Stage 2":row.kind)+" Tax Invoice",parents:[row.parentId],trashed:false,shared:false,version:"99",modifiedTime:modified});
    return Response.json(snapshot(row.docId,blank(row)));
  }) as typeof fetch;
  const result=await freezeA10CandidateManifest({rawSkeleton,expectedSha256:a10Sha256(rawSkeleton),token:"fake",fetchImpl});
  assert.equal(JSON.parse(result.manifest).templates.every((r:{driveVersion:string})=>r.driveVersion==="99"),true);
  assert.equal(result.sha256,a10Sha256(result.manifest));
  await assert.rejects(freezeA10CandidateManifest({rawSkeleton,expectedSha256:"0".repeat(64),token:"fake",fetchImpl}),/checksum/);
  const wrong=JSON.stringify({schema:"oro-a10-v1",priceListTokenSha256:"",templates:candidates.map(v=>({...v,driveVersion:null,modifiedTime:"changed"}))});
  await assert.rejects(freezeA10CandidateManifest({rawSkeleton:wrong,expectedSha256:a10Sha256(wrong),token:"fake",fetchImpl}),/changed/);
});
