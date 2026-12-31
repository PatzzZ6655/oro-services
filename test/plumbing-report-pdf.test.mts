import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import {
  emptyPlumbingReportDraft,
  parsePlumbingReportDraft,
} from "@/lib/platform/reports/plumbing/index";
import {
  FORMAL_REPORT_PDF_REQUIRED,
  isPdfBytes,
  melbourneInspectionDateLabel,
  plumbingReportPdfFilename,
  renderPlumbingReportPdf,
} from "@/lib/platform/reports/plumbing/pdf";
import { handlePlumbingReportPdfPost } from "@/lib/platform/reports/plumbing/handle";

function draft(overrides: Record<string, unknown> = {}) {
  return parsePlumbingReportDraft({
    ...emptyPlumbingReportDraft(new Date("2026-12-26T01:00:00.000Z")),
    jobId: "JOB-1001",
    propertySummary: "12 Test Street, Richmond",
    agencyCompanyName: "Barry Plant - Jane Gao",
    findingsSummary: "Moisture was found under the kitchen sink.",
    workCompleted: "Isolated the supply and replaced the leaking flexi hose.",
    recommendations: "Monitor the cupboard for 48 hours.",
    inspectionDate: "2026-12-26",
    ...overrides,
  });
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = pdfjs.getDocument({ data: bytes });
  const doc = await loading.promise;
  const pages: string[] = [];
  for (let index = 1; index <= doc.numPages; index += 1) {
    const page = await doc.getPage(index);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  return pages.join("\n");
}

test("a formal single-module plumbing report renders a valid branded PDF", async () => {
  const current = draft({ selectedModules: ["leak_investigation"] });
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(isPdfBytes(rendered.bytes), true);
  assert.equal(Buffer.from(rendered.bytes.subarray(0, 5)).toString(), "%PDF-");
  assert.equal(rendered.byteSize > 500, true);
  assert.equal(rendered.filename, "EMP_RPT_DRAFT_Plumbing_Report.pdf");
  assert.equal(rendered.sha256.length, 64);
  assert.equal(rendered.pageCount >= 1, true);
  const loaded = await PDFDocument.load(rendered.bytes);
  assert.equal(loaded.getPageCount(), rendered.pageCount);
  const again = await renderPlumbingReportPdf(current);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.sha256, rendered.sha256);
  const text = await pdfText(rendered.bytes);
  assert.match(text, /Emporo Plumbing Pty Ltd/);
  assert.match(text, /EMP_RPT_DRAFT/);
  assert.match(text, /Barry Plant/);
  assert.equal(text.includes("Jane Gao"), false);
  assert.match(text, /12 Test Street, Richmond/);
  assert.match(text, /Leak Investigation/);
  assert.match(text, /Moisture was found under the kitchen sink/);
  assert.match(text, /26 December 2026/);
  assert.match(text, /AEDT|AEST/);
  assert.equal(melbourneInspectionDateLabel("2026-12-26").includes("AEDT"), true);
});

test("a multi-module formal report keeps bullets, specialist GST wording, and photo captions", async () => {
  const current = draft({
    selectedModules: ["leak_investigation", "specialist_partner_referral", "recommendations_compliance"],
    findingsSummary: "Moisture under the sink\nWeeping flexi hose",
    photos: [
      { id: "photo-1", caption: "Kitchen cupboard", evidenceNote: "Damp kickboard", moduleId: "leak_investigation" },
      { id: "photo-2", caption: "Flexi hose", evidenceNote: "Weeping nut", moduleId: "leak_investigation" },
    ],
    sections: {
      leak_investigation: {
        investigationNotes: "Kitchen cupboard was damp",
        meterPressureIsolation: "Meter ticked with taps closed\nIsolation valve held",
        moistureFindings: "High reading at the kickboard",
      },
    },
  });
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const text = await pdfText(rendered.bytes);
  assert.match(text, /• Moisture under the sink/);
  assert.match(text, /• Weeping flexi hose/);
  assert.match(text, /Kitchen cupboard was damp/);
  assert.equal(/Kitchen cupboard was damp/.test(text) && !text.includes("• Kitchen cupboard was damp"), true);
  assert.match(text, /• Meter ticked with taps closed/);
  assert.match(text, /\$550–\$750 inc GST/);
  assert.equal(text.includes("+ GST"), false);
  assert.match(text, /Kitchen cupboard/);
  assert.match(text, /Flexi hose/);
  assert.match(text, /non-invasive visual inspection/);
  assert.equal(/\n\s*1[.)]\s+/.test(text), false);
});

test("long multi-page report content paginates with clean margins", async () => {
  const paragraph = "Accessible pipework, fittings, and wet-area surfaces were inspected and the finding was recorded in sequence for the agency file. ";
  const current = draft({
    selectedModules: [
      "leak_investigation",
      "blocked_drain_cctv",
      "hot_water_service",
      "fixtures_tapware_toilet",
      "stormwater_roof_gutter",
      "specialist_partner_referral",
      "recommendations_compliance",
    ],
    findingsSummary: paragraph.repeat(40),
    workCompleted: paragraph.repeat(30),
    recommendations: paragraph.repeat(20),
  });
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(rendered.pageCount > 1, true);
  const loaded = await PDFDocument.load(rendered.bytes);
  assert.equal(loaded.getPageCount(), rendered.pageCount);
  for (const page of loaded.getPages()) {
    const { width, height } = page.getSize();
    assert.equal(Math.round(width), 595);
    assert.equal(Math.round(height), 842);
  }
});

test("Handyman report_mode none refuses a formal report PDF", async () => {
  const current = draft({ trade: "handyman", explicitFormalOverride: false });
  assert.equal(current.reportMode, "none");
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, false);
  if (rendered.ok) return;
  assert.equal(rendered.status, 422);
  assert.equal(rendered.error, FORMAL_REPORT_PDF_REQUIRED);
  assert.match(rendered.message, /do not require a formal plumbing report/);

  const handled = await handlePlumbingReportPdfPost({ draft: current });
  assert.equal(handled.kind, "json");
  if (handled.kind !== "json") return;
  assert.equal(handled.status, 422);
});

test("an explicit Handyman formal opt-in can render a report PDF", async () => {
  const current = draft({
    trade: "handyman",
    explicitFormalOverride: true,
    selectedModules: ["recommendations_compliance"],
  });
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(isPdfBytes(rendered.bytes), true);
  assert.equal(plumbingReportPdfFilename(current.reportNumber,current.trade), rendered.filename);
});

test("Emoro reports use the ochre brand and stay separate from Tax Invoice PDF generation", async () => {
  const current = draft({ billingEntity: "emoro", selectedModules: ["recommendations_compliance"] });
  const rendered = await renderPlumbingReportPdf(current);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(rendered.filename, "EMB_RPT_DRAFT_Plumbing_Report.pdf");
  const text = await pdfText(rendered.bytes);
  assert.match(text, /Emoro Building Pty Ltd/);
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/lib/platform/reports/plumbing/pdf.ts", import.meta.url), "utf8"));
  assert.equal(source.includes("native-doc-v4"), false);
  assert.equal(source.includes("invoice-qr"), false);
  assert.equal(source.includes("renderInvoicePreview"), false);
});

test("report purpose controls title and cover without claiming compliance or requiring photographs",async()=>{
  const {buildPrintablePlumbingReport}=await import("@/lib/platform/reports/plumbing/printable");
  for(const [purpose,title,layout] of [["service","Plumbing Service Report","compact"],["assessment","Plumbing Assessment Report","detailed"]] as const){
    const current=draft({reportPurpose:purpose,photos:[],selectedModules:["fixtures_tapware_toilet"]});
    const printable=buildPrintablePlumbingReport(current);
    assert.equal(printable.title,title);assert.equal(printable.reportLayout,layout);
    assert.equal(printable.outcome,"not_assessed");
    assert.equal(printable.reportSubtitle,purpose==="assessment"?"Fixtures and tapware assessment":undefined);
    const rendered=await renderPlumbingReportPdf(current);assert.ok(rendered.ok);
    if(rendered.ok){const text=await pdfText(rendered.bytes);assert.match(text,/Report Terms, Scope & Limitations/);assert.match(text,/not recorded/i);assert.equal(text.includes("Site photo evidence"),false);assert.match(text,/cannot lawfully be excluded/);}
  }
});

test("only explicit defect checks retain priority; critical and urgent are not inferred from prose",()=>{
 const current=draft({selectedModules:["leak_investigation"],checkResults:{leak_investigation:{investigationNotes:"issue_noted",meterPressureIsolation:"satisfactory"}},checkPriorities:{leak_investigation:{investigationNotes:"critical",meterPressureIsolation:"critical",moistureFindings:"urgent",unknown:"critical"}}});
 assert.deepEqual(current.checkPriorities,{leak_investigation:{investigationNotes:"critical"}});
 assert.equal(draft({findingsSummary:"Critical issue mentioned only in text"}).checkPriorities?.leak_investigation,undefined);
});

test("assessment combines old condition and diagnostic purposes, without implying a whole property inspection",async()=>{
 const {buildPrintablePlumbingReport}=await import("@/lib/platform/reports/plumbing/printable");
 for(const legacy of ["diagnostic","condition","inspection","investigation"]){
   const current=draft({reportPurpose:legacy,selectedModules:["leak_investigation"]});
   assert.equal(current.reportPurpose,"assessment");
   const report=buildPrintablePlumbingReport(current);
   assert.equal(report.title,"Plumbing Assessment Report");
   assert.equal(report.reportSubtitle,"Leak assessment");
 }
 assert.equal(buildPrintablePlumbingReport(draft({reportPurpose:undefined,selectedModules:["blocked_drain_cctv"]})).reportSubtitle,"Drain assessment");
 assert.equal(buildPrintablePlumbingReport(draft({reportPurpose:"assessment",selectedModules:["blocked_drain_cctv","leak_investigation"]})).reportSubtitle,"Recorded observations and tests");
 const result=await renderPlumbingReportPdf(draft({reportPurpose:"assessment",photos:[],selectedModules:["leak_investigation"]}));
 assert.ok(result.ok);
 if(result.ok)assert.match(await pdfText(result.bytes),/Leak assessment/);
});
