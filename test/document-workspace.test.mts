import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentWorkspace, DocumentDraftPreview, DocumentFileReview } from "@/components/jobs/document-workspace";
import type { PriceSnapshot } from "@/lib/platform/service-catalogue/library";

const preview = (props:Partial<Parameters<typeof DocumentDraftPreview>[0]>={})=>renderToStaticMarkup(createElement(DocumentDraftPreview,{business:"emoro",kind:"Tax Invoice",address:"Example property",customer:"Fixture client",wording:"Project Scope:\nRepair fence\nWork Completed:\nDone",...props}));
const reviewed:PriceSnapshot={orgId:"fixture",billingEntity:"emoro",asOf:"2027-01-01",lines:[],selectedVersions:[],selection:{orgId:"fixture",billingEntity:"emoro",asOf:"2027-01-01",attendances:[],items:[],custom:[]},subtotalExGstCents:10000,gstCents:1000,totalIncGstCents:11000};

test("desktop preview shares the existing editor without exposing a second mobile pane or a write control",()=>{
 const html=renderToStaticMarkup(createElement(DocumentWorkspace,{preview:createElement("span",null,"Preview"),children:createElement("input",{"aria-label":"Main editor"})}));
 assert.match(html,/data-document-workspace/);assert.match(html,/min-\[1100px\]:grid-cols/);assert.match(html,/aria-label="Draft document preview" class="hidden /);
 assert.equal((html.match(/Main editor/g)||[]).length,1);
 assert.doesNotMatch(html,/<form|<button|<iframe/);
});
test("draft preview keeps brand, property, pasted wording and amounts separate",()=>{
 const html=preview({wording:"<script>example</script>\n$999",unapplied:true});
 assert.match(html,/Emoro Building/);assert.match(html,/Example property/);assert.match(html,/&lt;script&gt;example&lt;\/script&gt;/);
 assert.match(html,/Unapplied wording/);assert.match(html,/No reviewed document amount shown/);
 assert.match(html,/not the formal PDF layout/);assert.doesNotMatch(html,/Entered manual total|AMOUNT DUE|<script>/);
});
test("only same-brand reviewed pricing is shown; quote amounts are not a demand for payment",()=>{
 const invoice=preview({price:reviewed});
 assert.match(invoice,/Reviewed calculator result only/);assert.match(invoice,/\$110\.00/);assert.match(invoice,/AMOUNT DUE/);
 assert.doesNotMatch(preview({business:"emporo",price:reviewed}),/\$110\.00/);
 const quote=preview({kind:"Quote",price:reviewed,manualTotal:"$220.00"});
 assert.match(quote,/\$110\.00/);assert.match(quote,/Entered manual total: \$220\.00/);assert.doesNotMatch(quote,/AMOUNT DUE/);
});
test("actual file review does not synthesize a PDF URL or embed another provider",()=>{
 const html=renderToStaticMarkup(createElement(DocumentFileReview,{}));
 assert.match(html,/No generated PDF/);assert.doesNotMatch(html,/href=|<iframe/);
 const linked=renderToStaticMarkup(createElement(DocumentFileReview,{pdfHref:"/jobs/api/fixture/pdf"}));
 assert.match(linked,/href="\/jobs\/api\/fixture\/pdf"/);assert.match(linked,/Open generated PDF/);
});
test("quote and tax invoice reuse preview; phone reports are unchanged and price authority stays guarded",()=>{
 const component=(name:string)=>readFileSync(new URL("../src/components/jobs/"+name+".tsx",import.meta.url),"utf8");
 const invoice=component("invoice-wizard"),quote=component("quote-wizard"),pricing=component("service-pricing-workflow"),report=component("plumbing-report-builder");
 assert.match(invoice,/unifiedNarrative \? <button[^>]*hidden min-\[1100px\]:block/);
 assert.match(invoice,/onClick=\{enterManually\}>Open document editor \(manual\)/);
 assert.match(invoice,/<DocumentWorkspace preview=\{<DocumentDraftPreview/);
 assert.match(quote,/<DocumentWorkspace preview=\{<DocumentDraftPreview/);
 assert.match(invoice,/<DocumentFileReview pdfHref=\{form.pdfUrl\}/);
 assert.match(quote,/<DocumentFileReview pdfHref=\{formalPair\?\.pdfPath\|\|pdfUrl\}/);
 assert.match(pricing,/if\(live&&!result.previewOnly&&typeof result.reviewHash==="string"\)onVerified/);
 assert.match(pricing,/onSnapshot\?\.\(null\)/);
 assert.match(report,/Save attendance draft/);
 assert.doesNotMatch(report,/DocumentWorkspace/);
});

test("the desktop main quote entry and job documents use the same encoded editor link; legacy stays secondary",async()=>{
 const {quoteWorkspaceHref}=await import("@/lib/jobs-app/quote-draft-text");
 const href=quoteWorkspaceHref({business:"emoro",jobId:"fixture/job",title:"T&Q",address:"Example & Street",customer:"A+B",description:"Scope"});
 const url=new URL(href,"https://example.invalid");
 assert.equal(url.pathname,"/jobs/job/fixture%2Fjob/quote");
 assert.equal(url.searchParams.get("business"),"emoro");
 assert.equal(url.searchParams.get("address"),"Example & Street");
 assert.equal(url.searchParams.get("customer"),"A+B");
 assert.equal(url.searchParams.get("description"),"Scope");
 assert.equal(url.searchParams.has("amount"),false);
 const desk=readFileSync(new URL("../src/components/jobs/desk-list.tsx",import.meta.url),"utf8");
 const job=readFileSync(new URL("../src/components/jobs/job-record-screen.tsx",import.meta.url),"utf8");
 assert.match(desk,/if\(financialReview\|\|financialError\)return <HistoricalFinancialPanel/);
 assert.match(desk,/listsLoaded&&job&&!quoteBusy&&!quoteAsk \? <a href=\{quoteWorkspaceHref/);
 assert.match(desk,/Open Quote workspace<\/a>/);
 assert.match(desk,/<details open=\{quoteAsk\|\|quoteBusy\|\|Boolean\(quoteText.trim\(\)\|\|quoteAmount.trim\(\)\|\|createdQuote\)\}>/);
 assert.match(desk,/Quick quote \(legacy\)/);
 assert.ok(desk.indexOf("Open Quote workspace")<desk.indexOf("Quick quote (legacy)"));
 assert.match(desk,/Import quote from email/);assert.match(desk,/Flourish quote/);
 assert.match(job,/href=\{quoteWorkspaceHref\(/);
});
