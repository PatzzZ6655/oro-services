import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogueAsOf,initialServiceVersions,priceLibrarySelection,publicServiceRates,searchServices,validateQuantity,type PriceSelection,type ServiceVersion } from "../src/lib/platform/service-catalogue/library";
import { formatInvoiceNarrative,parseInvoiceNarrative } from "../src/lib/jobs-app/invoice-narrative";

const base:PriceSelection={orgId:"oro",billingEntity:"emoro",asOf:"2027-01-01",attendances:[],items:[],custom:[]};
const basin="emp-plumb-unclog-waste-basin",leak="emp-plumb-initial-leak-investigation",handy="emb-handy-general-labour";

test("catalogue separates priced entries and quote-required work, no cross-org search",()=>{
 const active=catalogueAsOf(initialServiceVersions,"oro",base.asOf);
 assert.equal(active.length,36);
 assert.equal(searchServices(active,"fence").find(r=>r.serviceId==="emb-fence-gate")?.rate.kind,"quote_required");
 assert.equal(publicServiceRates(active).length,6);
 assert.ok(searchServices(active,"gutter guard").some(r=>r.serviceId==="emb-gutter-cleaning"));
 assert.ok(searchServices(active,"pan connector").some(r=>r.serviceId==="emp-fixture-service"));
 assert.equal(catalogueAsOf(initialServiceVersions,"another-org",base.asOf).length,0);
});

test("multiple visits and trades use separate minimum, same visit discount and materials",()=>{
 const r=priceLibrarySelection({...base,attendances:[{attendanceId:"visit-a",serviceIds:[basin,leak,handy],plumbingMinutes:90,handymanMinutes:60,materialsCostExGstCents:2000},{attendanceId:"visit-b",serviceIds:[leak],plumbingMinutes:30}]});
 assert.equal(r.subtotalExGstCents,64600); // 360 + 80 + 26 + 180
 assert.equal(r.gstCents,6460);
 assert.equal(r.totalIncGstCents,71060);
 assert.equal(r.lines.filter(l=>l.attendanceId==="visit-a"&&l.amountExGstCents<0).length,1);
 assert.equal(r.lines.find(l=>l.label==="Materials")?.amountExGstCents,2600);
 assert.equal(r.selectedVersions.length,3);
});

test("quantity billable only for an approved unit price; custom requires reason",()=>{
 const fixture:ServiceVersion={orgId:"oro",serviceId:"fixture-demo",version:1,effectiveFrom:"2027-01-01",name:"Synthetic test item",aliases:[],catalogueBrand:"emoro",trade:"handyman",active:true,public:false,source:"test only",rate:{kind:"quantity",unit:"linear_metre",rateExGstCents:1234,gstApplicable:true}};
 const r=priceLibrarySelection({...base,items:[{serviceId:fixture.serviceId,quantity:"2.5"}],custom:[{description:"Synthetic custom",unit:"fixed",quantity:"1",rateExGstCents:1000,gstApplicable:true,reason:"Test fixture"}]},[...initialServiceVersions,fixture]);
 assert.equal(r.subtotalExGstCents,4085);assert.equal(r.gstCents,409);
 assert.throws(()=>validateQuantity("1.5","each"));assert.throws(()=>validateQuantity("0","linear_metre"));assert.throws(()=>validateQuantity("2","fixed"));
 assert.throws(()=>priceLibrarySelection({...base,items:[{serviceId:"emb-fence-gate",quantity:"10"}]}));
 assert.throws(()=>priceLibrarySelection({...base,custom:[{description:"unknown",unit:"fixed",quantity:"1",rateExGstCents:1000,gstApplicable:true,reason:""}]}));
});

test("retirement blocks old version and issued snapshot cannot change with new rate",()=>{
 const first=initialServiceVersions.find(r=>r.serviceId===handy)!;
 const input={...base,asOf:"2026-12-31",attendances:[{attendanceId:"a",serviceIds:[handy],handymanMinutes:60}]};
 const saved=priceLibrarySelection(input);
 const latest={...first,version:3,effectiveFrom:"2027-01-02",active:false};
 assert.throws(()=>priceLibrarySelection({...input,asOf:"2027-01-02"},[...initialServiceVersions,latest]));
 assert.equal(saved.totalIncGstCents,8800);assert.equal(saved.selectedVersions[0]!.version,1);
});

test("rejects duplicate visits, duplicate service, zero or missing minutes, and indicative fee",()=>{
 for(const entries of [
  [{attendanceId:"a",serviceIds:[handy],handymanMinutes:60},{attendanceId:"a",serviceIds:[handy],handymanMinutes:60}],
  [{attendanceId:"a",serviceIds:[handy,handy],handymanMinutes:60}],
  [{attendanceId:"a",serviceIds:[handy],handymanMinutes:0}],
  [{attendanceId:"a",serviceIds:[handy]}],
  [{attendanceId:"a",serviceIds:["emp-partner-specialist-leak-detection"]}],
 ])assert.throws(()=>priceLibrarySelection({...base,attendances:entries}));
});

test("single narrative block has three headings and never silently accepts malformed content",()=>{
 const original={primaryObjective:"Restore operation.",tasks:[{label:"Repair",text:"Replaced fitting.\nTested on site."}],recommendation:"Monitor.",recommendationOn:true};
 const formatted=formatInvoiceNarrative(original);
 const parsed=parseInvoiceNarrative(formatted);
 assert.ok(parsed.ok);
 if(parsed.ok){assert.equal(parsed.value.primaryObjective,original.primaryObjective);assert.equal(parsed.value.tasks[0]!.text,"Repair: Replaced fitting.\nTested on site.");assert.equal(parsed.value.recommendation,original.recommendation);}
 assert.equal(parseInvoiceNarrative("Project Scope:\nWork Completed:\nRecommendations:").ok,false);
 assert.equal(parseInvoiceNarrative("Project Scope:\nScope\nProject Scope:\nWork Completed:\nRecommendations:").ok,false);
 assert.equal(parseInvoiceNarrative("extra\n"+formatted).ok,false);
});

import { validatedVersion,loadLibraryVersions,appendApprovedVersion,buildInitialInternalLibrarySeed } from "../src/lib/platform/service-catalogue/library-store";
import type { Query } from "../src/lib/jobs/queries";
import { reportToEditableDraft } from "../src/lib/platform/reports/plumbing/document-draft";
import type { PlumbingReportDraft } from "../src/lib/platform/reports/plumbing/types";

test("catalogue storage refuses invalid rate identity, anonymous publish and empty enabled reads",async()=>{
 const row={...initialServiceVersions.find(r=>r.serviceId===handy)!,approvedBy:"fixture-user",approvalRef:"fixture-approval"};
 assert.equal(validatedVersion(row).serviceId,handy);
 assert.throws(()=>validatedVersion({...row,approvedBy:""}));
 assert.throws(()=>validatedVersion({...row,rate:{kind:"quote_required"}}));
 const queries:unknown[]=[];
 const query=(async(sql:string,params?:unknown[])=>{queries.push([sql,params]);return [{version:1}];}) as Query;
 await appendApprovedVersion(query,"oro",row);
 assert.equal(queries.length,1);
 await assert.rejects(appendApprovedVersion(query,"other",row));assert.equal(queries.length,1);
 const empty=(async()=>[]) as Query;
 await assert.rejects(loadLibraryVersions(empty,"oro","2027-01-01"));
});

test("report import preserves source and separates completed work from proposed repairs",()=>{
 const report={orgId:"oro",billingEntity:"emoro",jobId:"fixture-job",inspectionDate:"2027-01-01",status:"draft",workCompleted:"Tightened gate hinge.",recommendations:"Replace damaged fence later.",locationDetails:[{id:"issue-1",level:"Outside",area:"Rear",element:"Fence",observation:"Panel leaning",result:"issue_noted"},{id:"done-1",level:"Outside",area:"Rear",element:"Gate",observation:"Loose hinge",result:"rectified"}]} as unknown as PlumbingReportDraft;
 const source={orgId:"oro",business:"emoro" as const,jobId:"fixture-job",attendanceDate:"2027-01-01",revision:2};
 const invoice=reportToEditableDraft({source,report,kind:"invoice"});
 assert.equal(invoice.kind,"invoice");if(invoice.kind==="invoice"){assert.match(invoice.wording,/Tightened gate hinge/);assert.doesNotMatch(invoice.wording,/Replace damaged fence/);}
 const quote=reportToEditableDraft({source,report,kind:"quote",selectedIssueIds:["issue-1"],includeRecommendations:true});
 assert.equal(quote.kind,"quote");if(quote.kind==="quote"){assert.match(quote.scope,/Panel leaning/);assert.doesNotMatch(quote.scope,/Tightened gate hinge/);}
 assert.throws(()=>reportToEditableDraft({source,report,kind:"quote",selectedIssueIds:["done-1"]}));
 assert.throws(()=>reportToEditableDraft({source:{...source,business:"emporo"},report,kind:"invoice"}));
 assert.equal(report.workCompleted,"Tightened gate hinge.");
});

import { invoiceAmountTableRows } from "../src/lib/platform/service-catalogue/library";
test("manual example is reconstructed as four calculated lines and exact GST total",()=>{
 const r=priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[basin,leak],plumbingMinutes:90}]});
 const table=invoiceAmountTableRows(r);
 assert.deepEqual(table.map(row=>row.amount),["$300.00","$180.00","$60.00","-$180.00","$360.00","$36.00","$396.00"]);
 assert.match(table[2]!.description,/30 mins/);
 assert.match(table[3]!.description,/Same-Visit Combined Work Discount/);
 assert.equal(JSON.stringify(table).includes("fixture"),false);
});

import { planCatalogueAmountRows,planCatalogueAmountValues,assertCatalogueAmountTable } from "../src/lib/platform/invoices/catalogue-amount-table";
function fixtureDoc(values:string[][]){
 let i=20;
 return {revisionId:"fixture-revision",body:{content:[{startIndex:10,table:{tableRows:values.map(row=>({tableCells:row.map(value=>{const content=value+"\n";const startIndex=i;i+=content.length;const endIndex=i;i+=3;return {content:[{startIndex,endIndex,paragraph:{elements:[{textRun:{content}}]}}]};})}))}}]}};
}
test("copied General amount table plans exact row expansion, rejects drift, verifies final amounts",()=>{
 const r=priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[basin,leak],plumbingMinutes:90}]});
 const skeleton=[["Description","Amount (AUD)"],["Labour","$ {{labour_amount}}"],["Subtotal (excl. GST):","$ subtotal_ex_gst"],["GST (10%):","$ gst_amount"],["TOTAL (incl. GST) — AMOUNT DUE:","$ total_inc_gst"]];
 const rows=planCatalogueAmountRows(fixtureDoc(skeleton),r);assert.equal(rows.requests.length,3);
 assert.throws(()=>planCatalogueAmountRows(fixtureDoc([...skeleton,["Unexpected","$0"]]),r));
 const grown=[...skeleton.slice(0,2),["",""],["",""],["",""],...skeleton.slice(2)];
 const edit=planCatalogueAmountValues(fixtureDoc(grown),r);assert.ok(edit.requests.length>0);assert.equal(edit.revisionId,"fixture-revision");
 assert.throws(()=>planCatalogueAmountValues(fixtureDoc(skeleton),r));
 const completed=[skeleton[0]!,...invoiceAmountTableRows(r).map(row=>[row.description,row.amount])];assert.doesNotThrow(()=>assertCatalogueAmountTable(fixtureDoc(completed),r));
 completed[completed.length-1]![1]="$999";assert.throws(()=>assertCatalogueAmountTable(fixtureDoc(completed),r));
});

import { reviewLibraryPrice,requireReviewedLibraryPrice } from "../src/lib/platform/service-catalogue/library-review";
test("server recomputes exact review ignoring client totals and refuses changed scope or rate",()=>{
 const identity={orgId:"oro",business:"emoro" as const,jobId:"fixture",documentKind:"general_invoice" as const,asOf:base.asOf};
 const input={...base,attendances:[{attendanceId:"a",serviceIds:[basin,leak],plumbingMinutes:90}],totalIncGstCents:1};
 const review=reviewLibraryPrice(identity,input,initialServiceVersions);
 assert.equal(review.snapshot.totalIncGstCents,39600);
 assert.equal(requireReviewedLibraryPrice(identity,input,initialServiceVersions,review.reviewHash).totalIncGstCents,39600);
 assert.throws(()=>requireReviewedLibraryPrice({...identity,jobId:"other"},input,initialServiceVersions,review.reviewHash));
 assert.throws(()=>requireReviewedLibraryPrice(identity,{...input,attendances:[{...input.attendances[0]!,plumbingMinutes:105}]},initialServiceVersions,review.reviewHash));
 assert.throws(()=>reviewLibraryPrice(identity,{...input,billingEntity:"emporo"},initialServiceVersions));
});

import { fillReviewedCatalogueTable } from "../src/lib/platform/invoices/catalogue-amount-table";
test("draft-table orchestration verifies identity and readback before allowing registration",async()=>{
 const snapshot=priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[basin,leak],plumbingMinutes:90}]});
 const skeleton=[["Description","Amount (AUD)"],["Labour","$ {{labour_amount}}"],["Subtotal (excl. GST):","$ subtotal_ex_gst"],["GST (10%):","$ gst_amount"],["TOTAL (incl. GST) — AMOUNT DUE:","$ total_inc_gst"]];
 const grown=[...skeleton.slice(0,2),["",""],["",""],["",""],...skeleton.slice(2)];
 const filled=[skeleton[0]!,...invoiceAmountTableRows(snapshot).map(row=>[row.description,row.amount])];
 const docs=[fixtureDoc(skeleton),fixtureDoc(grown),fixtureDoc(filled)];let writes=0,checks=0;
 await fillReviewedCatalogueTable({snapshot,readDraft:async()=>docs.shift(),writeDraft:async(requests,revision)=>{assert.ok(requests.length);assert.equal(revision,"fixture-revision");writes++;},verifyDraftIdentity:()=>{checks++;}});
 assert.equal(writes,2);assert.equal(checks,3);
 const bad=[fixtureDoc(skeleton),fixtureDoc(grown),fixtureDoc(skeleton)];
 await assert.rejects(fillReviewedCatalogueTable({snapshot,readDraft:async()=>bad.shift(),writeDraft:async()=>{},verifyDraftIdentity:()=>{}}));
});

import { prepareCatalogueDocument,executePreparedCatalogueDraft,priorCatalogueDocuments } from "../src/lib/platform/service-catalogue/document-preflight";
test("document preflight forbids existing/staged/different reviewed prices; no reserve before template verification",async()=>{
 const identity={orgId:"oro",business:"emoro" as const,jobId:"a".repeat(32),documentKind:"general_invoice" as const,asOf:base.asOf};
 const selection={...base,attendances:[{attendanceId:"a",serviceIds:[handy],handymanMinutes:60}]};
 const reviewed=reviewLibraryPrice(identity,selection,initialServiceVersions);
 const input={identity,selection,reviewHash:reviewed.reviewHash,invoiceType:"general"};
 const prior={quotes:0,invoices:0,other:0};
 const plan=prepareCatalogueDocument(input,initialServiceVersions,prior);
 assert.equal(plan.snapshot.totalIncGstCents,12000);
 assert.throws(()=>prepareCatalogueDocument({...input,invoiceType:"stage1"},initialServiceVersions,prior));
 assert.throws(()=>prepareCatalogueDocument(input,initialServiceVersions,{...prior,quotes:1}));
 assert.throws(()=>prepareCatalogueDocument({...input,existingDocId:"fixture"},initialServiceVersions,prior));
 assert.throws(()=>prepareCatalogueDocument({...input,reviewHash:"wrong"},initialServiceVersions,prior));
 let steps:string[]=[];
 const deps={plan,verifyTemplate:async()=>{steps.push("template");},reserve:async()=>{steps.push("reserve");return {number:"EMB_INV_0001",reservationId:"fixture"};},copyAndFill:async()=>{steps.push("copy");return {docId:"fixture-doc-id",verifiedTable:true};},register:async()=>{steps.push("register");}};
 assert.deepEqual(await executePreparedCatalogueDraft(deps),{number:"EMB_INV_0001",docId:"fixture-doc-id"});
 assert.deepEqual(steps,["template","reserve","copy","register"]);
 steps=[];await assert.rejects(executePreparedCatalogueDraft({...deps,verifyTemplate:async()=>{throw Error("mismatch");}}));assert.deepEqual(steps,[]);
 steps=[];await assert.rejects(executePreparedCatalogueDraft({...deps,copyAndFill:async()=>{steps.push("copy");return {docId:"fixture-doc-id",verifiedTable:false};}}));assert.deepEqual(steps,["template","reserve","copy"]);
 await assert.rejects(priorCatalogueDocuments((async()=>{throw Error("unavailable")}) as Query,identity.jobId));
});

import { buildCatalogueQuoteSnapshot } from "../src/lib/platform/quotes/online/catalogue-snapshot";
import { parseFrozenQuoteSnapshot } from "../src/lib/platform/quotes/online/snapshot";
test("quote projection preserves verified totals/discount and excludes internal custom reason, versions and material cost",()=>{
 const identity={orgId:"oro",business:"emoro" as const,jobId:"fixture",documentKind:"quote" as const,asOf:base.asOf};
 const selection={...base,attendances:[{attendanceId:"fixture-a",serviceIds:[basin,leak],plumbingMinutes:90,materialsCostExGstCents:2000}],custom:[{description:"Fixture extra",unit:"fixed" as const,quantity:"1",rateExGstCents:1000,gstApplicable:true,reason:"internal only"}]};
 const review=reviewLibraryPrice(identity,selection,initialServiceVersions);
 const plan=prepareCatalogueDocument({identity,selection,reviewHash:review.reviewHash,quotePricing:"one"},initialServiceVersions,{quotes:0,invoices:0,other:0});
 const snapshot=buildCatalogueQuoteSnapshot({plan,quoteNumber:"EMB_Q_0001",customerName:"Fictional customer",address:"Fictional address",recipientName:"Fixture",recipientEmail:"fixture@example.invalid",scopeItems:["Fixture scope"],expiresAt:"2027-01-14T00:00:00Z"});
 assert.equal(snapshot.totalIncGstCents,43560);
 assert.ok(snapshot.lineItems.some(l=>l.amountExGstCents===-18000));
 assert.ok(parseFrozenQuoteSnapshot(snapshot));
 const body=JSON.stringify(snapshot);assert.doesNotMatch(body,/internal only|materialsCostExGstCents|selectedVersions|fixture-a/);
});

import { buildVersionedPriceListView } from "../src/lib/platform/service-catalogue/versioned-price-list";
test("customer price list projection is generated from current approved library versions only",()=>{
 const view=buildVersionedPriceListView(initialServiceVersions,"oro","2027-01-01");
 assert.equal(view.businesses.flatMap(b=>b.trades.flatMap(t=>t.items)).length,6);
 const s=JSON.stringify(view);
 assert.doesNotMatch(s,/emb-fence-gate|source_ref|Historical service category|approvedBy/);
 const baseRow=initialServiceVersions.find(r=>r.serviceId===handy)!;
 const retired={...baseRow,version:3,effectiveFrom:"2027-01-02",active:false,public:false};
 assert.equal(buildVersionedPriceListView([...initialServiceVersions,retired],"oro","2027-01-02").businesses.flatMap(b=>b.trades.flatMap(t=>t.items)).length,5);
});

import { catalogueFormalQuoteFields } from "../src/lib/platform/quotes/online/catalogue-formal-draft";
import { readStoredCatalogueDraft,catalogueInvoiceFigures } from "../src/lib/platform/service-catalogue/stored-document";
import { catalogueDocumentsLiveOn,catalogueJobLock,reserveLegacyWithCatalogueGuard } from "../src/lib/platform/service-catalogue/live-admission";

test("formal quote draft preserves reviewed total or refuses mixed GST incompatible with existing template",()=>{
 const identity={orgId:"oro",business:"emoro" as const,jobId:"fixture",documentKind:"quote" as const,asOf:base.asOf};
 const selection={...base,attendances:[{attendanceId:"fixture-a",serviceIds:[basin,leak],plumbingMinutes:90}]};
 const review=reviewLibraryPrice(identity,selection,initialServiceVersions);
 const plan=prepareCatalogueDocument({identity,selection,reviewHash:review.reviewHash,quotePricing:"one"},initialServiceVersions,{quotes:0,invoices:0,other:0});
 const fields=catalogueFormalQuoteFields(plan,"Fixture scope");
 assert.equal(fields.amount,"360.00");assert.match(fields.sections.workItems[0]!.desc,/Combined Work Discount/);
 assert.match(fields.sections.notes[2]!,/396.00/);
 assert.throws(()=>catalogueFormalQuoteFields({...plan,snapshot:{...plan.snapshot,gstCents:0,totalIncGstCents:36000}},"Fixture scope"));
});

test("stored catalogue snapshot admits only exact registered job/document/hash and rejects stale amount table",async()=>{
 const identity={orgId:"oro",business:"emoro" as const,jobId:"a".repeat(32),documentKind:"general_invoice" as const,asOf:base.asOf};
 const selection={...base,attendances:[{attendanceId:"fixture-a",serviceIds:[basin,leak],plumbingMinutes:90}]};
 const review=reviewLibraryPrice(identity,selection,initialServiceVersions);
 const row={number:"EMB_INV_0001",business:"emoro",job_id:identity.jobId,sections:{docId:"fixture-doc-id",cataloguePricing:{state:"registered",identity,...review}}};
 const q=(async()=>[row]) as Query;
 const input={business:"emoro" as const,jobId:identity.jobId,number:row.number,docId:"fixture-doc-id",kind:"invoice" as const};
 const stored=await readStoredCatalogueDraft(q,input);assert.ok(stored);
 const completed=[["Description","Amount (AUD)"],...invoiceAmountTableRows(review.snapshot).map(r=>[r.description,r.amount])];
 assert.deepEqual(catalogueInvoiceFigures(stored!,fixtureDoc(completed)),{amountEx:"360.00",gst:"36.00",amountInc:"396.00"});
 completed[completed.length-1]![1]="$999";assert.throws(()=>catalogueInvoiceFigures(stored!,fixtureDoc(completed)));
 await assert.rejects(readStoredCatalogueDraft((async()=>[{...row,sections:{...row.sections,cataloguePricing:{...row.sections.cataloguePricing,state:"reserved"}}}]) as Query,input));
 await assert.rejects(readStoredCatalogueDraft(q,{...input,docId:"other-doc"}));
});

test("live library defaults off and legacy reservation keeps exact old path while off",async()=>{
 assert.equal(catalogueDocumentsLiveOn({}),false);
 assert.equal(catalogueDocumentsLiveOn({PLATFORM_SERVICE_PRICE_LIBRARY_DOCUMENTS_LIVE:"1"}),false);
 assert.equal(catalogueJobLock("oro","a-b-c"),"oro-document:oro:abc");
 const q=(async()=>[]) as Query;
 assert.equal(await reserveLegacyWithCatalogueGuard(q,"fixture",async tx=>{assert.equal(tx,q);return "old";},{}),"old");
});

test("new ordinary plumbing version preserves exact $150 + $30 inclusive pricing and old rates",()=>{
 const general="emp-plumb-general-first-hour";
 const priced=(minutes:number,asOf="2027-01-01")=>priceLibrarySelection({...base,asOf,attendances:[{attendanceId:"general-plumbing",serviceIds:[general],plumbingMinutes:minutes}]});
 assert.equal(priced(15).totalIncGstCents,15000);
 assert.equal(priced(30).totalIncGstCents,15000);
 assert.equal(priced(31).totalIncGstCents,18000);
 assert.equal(priced(45).totalIncGstCents,18000);
 assert.equal(priced(46).totalIncGstCents,21000);
 assert.equal(priced(60).totalIncGstCents,21000);
 assert.equal(priced(61).totalIncGstCents,24000);
 assert.equal(priced(75).totalIncGstCents,24000);
 assert.equal(priced(90).totalIncGstCents,27000);
 assert.equal(priced(120).totalIncGstCents,33000);
 assert.equal(priced(150).totalIncGstCents,39000);
 assert.equal(priced(60).gstCents,1909);
 assert.equal(priced(60).subtotalExGstCents,19091);
 assert.equal(priced(60,"2026-12-31").totalIncGstCents,33000);
 assert.equal(priced(60).selectedVersions[0]!.version,2);
 assert.equal(priceLibrarySelection({...base,attendances:[{attendanceId:"existing",serviceIds:[leak],plumbingMinutes:30}]}).totalIncGstCents,19800);
 assert.throws(()=>priceLibrarySelection({...base,attendances:[{attendanceId:"mixed",serviceIds:[general,leak],plumbingMinutes:60}]}),/incompatible/);
});

test("persisted inclusive rate retains exact gross increment and rejects incompatible net",async()=>{
 const {validatedRate}=await import("../src/lib/platform/service-catalogue/library-store");
 const row=initialServiceVersions.find(v=>v.serviceId==="emp-plumb-general-first-hour"&&v.version===2)!;
 assert.equal(row.rate.kind,"timed");
 if(row.rate.kind!=="timed")throw new Error("expected timed");
 const rate=row.rate;
 const stored=validatedRate(rate,row);
 assert.deepEqual(stored,rate);
 assert.throws(()=>validatedRate({...rate,service:{...rate.service,additionalRateExGstCents:2726}},row),/Inclusive rate/);
});

test("stock selling price and non-stock procurement are classified, billed separately and never double counted",async()=>{
 const selection={...base,attendances:[{attendanceId:"a",serviceIds:[handy],handymanMinutes:60,stockMaterialPriceExGstCents:1500,nonStockMaterialCostExGstCents:2000}]};
 const r=priceLibrarySelection(selection);
 assert.equal(r.lines.find(x=>x.label==="Stock materials supplied")?.amountExGstCents,1500);
 assert.equal(r.lines.find(x=>x.label.startsWith("Non-stock materials supplied"))?.amountExGstCents,2600);
 assert.equal(r.totalIncGstCents,16510);
 assert.equal(priceLibrarySelection({...selection,attendances:[{...selection.attendances[0]!,stockMaterialPriceExGstCents:0,nonStockMaterialCostExGstCents:500}]}).lines.find(x=>x.label.startsWith("Non-stock materials supplied"))?.amountExGstCents,650);
 assert.throws(()=>priceLibrarySelection({...selection,attendances:[{...selection.attendances[0]!,materialsCostExGstCents:2000}]}),/not both/);
 assert.throws(()=>priceLibrarySelection({...selection,attendances:[{...selection.attendances[0]!,nonStockMaterialCostExGstCents:-1}]}),/Invalid rate/);
 const {reviewLibraryPrice}=await import("../src/lib/platform/service-catalogue/library-review");
 const review=reviewLibraryPrice({orgId:base.orgId,business:base.billingEntity,jobId:"fixture-job",documentKind:"general_invoice",asOf:base.asOf},selection,initialServiceVersions);
 assert.equal(review.snapshot.totalIncGstCents,r.totalIncGstCents);
});

test("versioned customer Price List explains minimum, access, non-stock procurement, urgent work and photo preparation",async()=>{
 const {buildVersionedPriceListView}=await import("../src/lib/platform/service-catalogue/versioned-price-list");
 const view=buildVersionedPriceListView(initialServiceVersions,"oro","2027-01-01");const copy=view.rules.map(rule=>rule.heading+" "+rule.body).join("\n");
 assert.match(copy,/cost plus 30%/);assert.match(copy,/not charged again as labour/);assert.match(copy,/brand, model or serial number/);assert.match(copy,/upper-storey/);assert.match(copy,/urgent/);assert.match(copy,/Group several small repairs/);
 assert.doesNotMatch(JSON.stringify(view),/internal only|source_ref|serviceId|CostExGstCents/);
 const prices=view.businesses.flatMap(b=>b.trades.flatMap(t=>t.items)).map(i=>i.wording).join("\n");
 assert.match(prices,/\$150\.00 incl\. GST.*\$30\.00 incl\. GST/);
 assert.match(prices,/\$120\.00 incl\. GST first 60 minutes.*\$22\.00 incl\. GST.*\$88\.00\/hour.*no separate minimum for combined work/);
 assert.match(prices,/\$330\.00 incl\. GST.*\$33\.00 incl\. GST/);
 assert.match(copy,/same worker’s time is never counted twice/);
 assert.doesNotMatch(prices,/ex GST/);
});

test("new live material selection rejects unclassified legacy input without changing history",async()=>{
 const {requireClassifiedLiveMaterials}=await import("../src/lib/platform/service-catalogue/library-review");
 const identity={orgId:base.orgId,business:base.billingEntity,jobId:"fixture-job",documentKind:"general_invoice" as const,asOf:base.asOf};
 const legacy={...base,attendances:[{attendanceId:"a",serviceIds:[handy],handymanMinutes:60,materialsCostExGstCents:2000}]};
 assert.throws(()=>requireClassifiedLiveMaterials(identity,legacy),/Classify/);
 assert.equal(priceLibrarySelection({...legacy,asOf:"2026-12-31"}).totalIncGstCents,11660);
 assert.equal(priceLibrarySelection(legacy).totalIncGstCents,14860);
 assert.doesNotThrow(()=>requireClassifiedLiveMaterials(identity,{...base,attendances:[{attendanceId:"a",serviceIds:[handy],handymanMinutes:60,nonStockMaterialCostExGstCents:2000}]}));
});

test("first private seed has one real effective version per service, no old dates or public rates",()=>{
 const day="2027-01-04";
 const rows=buildInitialInternalLibrarySeed(day,"synthetic owner","synthetic approval");
 assert.equal(rows.length,36);
 assert.equal(new Set(rows.map(r=>r.serviceId)).size,36);
 assert.equal(rows.filter(r=>r.rate.kind==="quote_required").length,30);
 assert.equal(rows.filter(r=>r.rate.kind==="timed").length,5);
 assert.equal(rows.filter(r=>r.rate.kind==="indicative").length,1);
 assert.ok(rows.every(r=>r.version===1&&r.effectiveFrom===day&&!r.public));
 assert.equal(catalogueAsOf(rows,"oro","2027-01-03").length,0);
 assert.equal(publicServiceRates(rows).length,0);
 assert.throws(()=>buildInitialInternalLibrarySeed("2026-12-31","owner","approval"),/backdated/);
 assert.throws(()=>buildInitialInternalLibrarySeed(day,"","approval"));
 const general=rows.find(r=>r.serviceId==="emp-plumb-general-first-hour")!;
 assert.equal(priceLibrarySelection({...base,asOf:day,attendances:[{attendanceId:"fixture",serviceIds:[general.serviceId],plumbingMinutes:45}]},rows).totalIncGstCents,18000);
});

test("standalone handyman minimum, combined actual time and no duplicate minimum",()=>{
 const hardware="emb-handy-door-hardware",general="emp-plumb-general-first-hour";
 const calc=(minutes:number,ids=[handy],date="2027-01-01")=>priceLibrarySelection({...base,asOf:date,attendances:[{attendanceId:"fixture",serviceIds:ids,handymanMinutes:minutes}]});
 for(const [minutes,expected] of [[1,12000],[15,12000],[16,12000],[30,12000],[45,12000],[60,12000],[61,14200],[120,20800]])assert.equal(calc(minutes!).totalIncGstCents,expected);
 const standalone=calc(30,[handy,hardware]);
 assert.equal(standalone.totalIncGstCents,12000);
 assert.equal(standalone.subtotalExGstCents,10909);
 assert.equal(standalone.gstCents,1091);
 assert.equal(standalone.lines.length,1);
 assert.equal(standalone.selectedVersions.length,2);
 assert.match(standalone.lines[0]!.label,/Handyman Labour.*60 mins minimum/);
 assert.equal(calc(15,[handy],"2026-12-31").totalIncGstCents,8800);
 const mixed=priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[general,handy,hardware],plumbingMinutes:30,handymanMinutes:30}]});
 assert.equal(mixed.totalIncGstCents,19400);
 assert.equal(mixed.subtotalExGstCents,17636);
 assert.equal(mixed.gstCents,1764);
 assert.equal(mixed.lines.filter(l=>l.label.includes("Handyman Labour")).length,1);
 assert.doesNotMatch(mixed.lines.find(l=>l.label.includes("Handyman Labour"))!.label,/minimum/i);
 const independent=priceLibrarySelection({...base,attendances:[{attendanceId:"plumbing",serviceIds:[general],plumbingMinutes:30},{attendanceId:"handyman",serviceIds:[handy],handymanMinutes:30}]});
 assert.equal(independent.totalIncGstCents,27000);
 for(const [minutes,expected] of [[15,17200],[30,19400],[60,23800],[75,26000]])assert.equal(priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[general,handy],plumbingMinutes:30,handymanMinutes:minutes!}]}).totalIncGstCents,expected);
 const row=initialServiceVersions.find(v=>v.serviceId===handy&&v.version===2)!;
 const stored=validatedVersion({...row,approvedBy:"fixture",approvalRef:"fixture"});
 assert.equal(stored.rate.kind,"timed");
 if(stored.rate.kind!=="timed")throw Error("Expected actual-time tariff");
 const storedRate=stored.rate;
 assert.equal(storedRate.service.actualTimeOnly,true);
 assert.deepEqual(storedRate.service.standaloneMinimum,{includedMinutes:60,standardRateExGstCents:10909});
 assert.throws(()=>validatedVersion({...stored,rate:{...storedRate,service:{...storedRate.service,standaloneMinimum:{includedMinutes:60,standardRateExGstCents:1000}}}}),/standalone minimum/);
 assert.throws(()=>validatedVersion({...stored,rate:{...storedRate,service:{...storedRate.service,includedMinutes:60}}}),/actual-time/);
 const first=initialServiceVersions.find(v=>v.serviceId===handy&&v.version===1)!;
 const wrong=[...initialServiceVersions.filter(v=>v.serviceId!==handy),first];
 assert.throws(()=>priceLibrarySelection({...base,attendances:[{attendanceId:"fixture",serviceIds:[handy,hardware],handymanMinutes:30}]},wrong),/incompatible/);
});
