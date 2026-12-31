import { isPlumbingReportModuleId, reportModuleAppliesToTrade } from "@/lib/platform/reports/plumbing/modules";
import { reportLocationProblems } from "@/lib/platform/reports/plumbing/locations";
import { reportChecklist } from "@/lib/platform/reports/plumbing/checklist";
import { PDFDocument } from "pdf-lib";
import type { BoundReportPhoto } from "@/lib/jobs-app/photo-drive";
import type { Business } from "@/lib/jobs-app/types";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import { bundleSizeGuard, inspectBundleAttachment, DUAL_PDF_BUNDLE_MAX_BYTES } from "@/lib/platform/reports/plumbing/bundle";
import { parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import { plumbingReportModule } from "@/lib/platform/reports/plumbing/modules";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { renderPlumbingReportPdf, sha256PdfBytes, taxInvoicePdfFilename } from "@/lib/platform/reports/plumbing/pdf";
import type { DurableAttachmentRecord } from "@/lib/platform/gmail-production/attachment-store";

/**
 * Input contract: ONLY a server-side invoice/job lookup and its verified original
 * PDF may populate this object. Never construct these facts from a client URL.
 * This offline preflight does not persist, approve or send anything.
 */
export type VerifiedInvoiceBundleSource = {
  orgId: string;
  business: Business;
  jobId: string;
  invoiceId: string;
  printedInvoiceNumber: string;
  version: string;
  address: string;
  agencyCompanyName: string;
  recipient: string;
  taxPdf: Uint8Array;
  taxSha256: string;
};

export type InvoiceReportSelection =
  | { mode: "invoice_only" }
  | { mode: "invoice_and_report"; draft: unknown };

type Failure = { ok: false; reason: string; liveSend: false; writesDatabase: false };
type Success = {
  ok: true;
  liveSend: false;
  writesDatabase: false;
  reviewHash: string;
  reportSnapshotHash: string;
  reportNumber: string;
  attachments: DurableAttachmentRecord[];
};
export type VerifiedInvoiceReportBundle = Failure | Success;
const fail = (reason: string): Failure => ({ ok: false, reason, liveSend: false, writesDatabase: false });

function compactJobId(value: string): string {
  return value.trim().replace(/-/g, "").toLowerCase();
}
function addressKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
function exactDate(value: unknown, now: Date): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value && value <= melbourneDate(now);
}

function reportRef(invoice: VerifiedInvoiceBundleSource): string {
  // One companion report per printed invoice version, no second numbering counter.
  // Do not strip deposit / stage / final suffixes.
  return invoice.printedInvoiceNumber.replace("_INV_", "_RPT_");
}

function matchesIdentity(invoice: VerifiedInvoiceBundleSource, raw: Record<string, unknown>): boolean {
  return raw.orgId === invoice.orgId
    && raw.billingEntity === invoice.business
    && typeof raw.jobId === "string" && compactJobId(raw.jobId) === compactJobId(invoice.jobId)
    && typeof raw.propertySummary === "string" && addressKey(raw.propertySummary) === addressKey(invoice.address)
    && typeof raw.agencyCompanyName === "string"
    && addressKey(reportAgencyCompanyName(raw.agencyCompanyName)) === addressKey(reportAgencyCompanyName(invoice.agencyCompanyName));
}

export async function prepareVerifiedInvoiceReportBundle(
  invoice: VerifiedInvoiceBundleSource,
  selection: InvoiceReportSelection,
  now = new Date(),
  resolvePhotos?: (ids:readonly string[])=>Promise<BoundReportPhoto[]|null>,
): Promise<VerifiedInvoiceReportBundle> {
  const prefix = invoice.business === "emoro" ? "EMB" : invoice.business === "emporo" ? "EMP" : "";
  if (!prefix || !invoice.orgId.trim() || !invoice.jobId.trim() || !invoice.invoiceId.trim() ||
    !invoice.version.trim() || !invoice.address.trim() || !invoice.agencyCompanyName.trim() ||
    !new RegExp(`^${prefix}_INV_\\d{4,}(?:_(?:D|S1|S2|F))?$`).test(invoice.printedInvoiceNumber)) return fail("invoice_identity_unverified");
  const recipient = invoice.recipient.trim().toLowerCase();
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(recipient)) return fail("invoice_recipient_unverified");
  // Reject oversized content before attempting to parse, and never render a stand-in invoice.
  if (invoice.taxPdf.byteLength > DUAL_PDF_BUNDLE_MAX_BYTES) return fail("attachment_too_large");
  const taxBytes = Buffer.from(invoice.taxPdf);
  const taxFilename = taxInvoicePdfFilename(invoice.printedInvoiceNumber);
  const taxProblem = inspectBundleAttachment(taxBytes, taxFilename);
  if (taxProblem) return fail(taxProblem.error);
  const taxSha = sha256PdfBytes(taxBytes);
  if (!/^[a-f0-9]{64}$/.test(invoice.taxSha256) || taxSha !== invoice.taxSha256) return fail("invoice_pdf_hash_mismatch");
  try {
    const pdf = await PDFDocument.load(taxBytes);
    if (pdf.getPageCount() < 1) return fail("invalid_attachment");
  } catch { return fail("invalid_attachment"); }

  let reportSnapshotHash = "";
  let reportNumber = "";
  let report: { bytes: Uint8Array; sha256: string; filename: string } | null = null;
  if (selection.mode === "invoice_and_report") {
    const raw = selection.draft && typeof selection.draft === "object" ? selection.draft as Record<string, unknown> : {};
    if (!matchesIdentity(invoice, raw)) return fail("report_identity_mismatch");
    if (!exactDate(raw.inspectionDate, now)) return fail("report_inspection_date_required");
    if (raw.trade !== "plumbing" && raw.trade !== "handyman") return fail("report_trade_required");
    const trade=raw.trade;
    if(!Array.isArray(raw.selectedModules)||raw.selectedModules.some(id=>!isPlumbingReportModuleId(id)||!reportModuleAppliesToTrade(id,trade)))return fail("report_scope_mismatch");
    const normalized = parsePlumbingReportDraft(raw, now);
    if (normalized.outcome==="rectified" && (normalized.selectedModules.some(id=>Object.values(normalized.checkResults?.[id]??{}).includes("issue_noted"))||normalized.locationDetails?.some(detail=>detail.result==="issue_noted")))return fail("report_outcome_conflict");
    const rawPhotos=Array.isArray(raw.photos)?raw.photos:[];
    if(rawPhotos.some(photo=>photo&&typeof photo==="object"&&Object.hasOwn(photo,"fileId")&&!(typeof photo.fileId==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(photo.fileId))))return fail("report_photo_invalid");
    const photoIds=normalized.photos.flatMap(photo=>photo.fileId?[photo.fileId]:[]);
    if(rawPhotos.filter(photo=>photo&&typeof photo==="object"&&photo.fileId).length!==photoIds.length||photoIds.length>8||new Set(photoIds).size!==photoIds.length)return fail("report_photo_invalid");
    let evidence:BoundReportPhoto[]=[];
    if(photoIds.length){
      if(!resolvePhotos)return fail("report_photo_unverified");
      try{const result=await resolvePhotos(photoIds);if(!result||result.length!==photoIds.length)return fail("report_photo_unverified");evidence=result}catch{return fail("report_photo_unverified")}
    }
    if (normalized.reportMode !== "formal") return fail("formal_report_not_requested");
    if (!normalized.findingsSummary.trim() || !normalized.workCompleted.trim()) return fail("report_narrative_required");
    reportNumber = reportRef(invoice);
    // Existing preview templates contain example observations. The actual companion
    // must never silently convert boilerplate into a record of work performed.
    const givenSections = raw.sections && typeof raw.sections === "object" ? raw.sections as Record<string, unknown> : {};
    const reviewedSections = { ...normalized.sections };
    for (const moduleId of normalized.selectedModules) {
      const module = plumbingReportModule(moduleId);
      const given = givenSections[moduleId] && typeof givenSections[moduleId] === "object" ? givenSections[moduleId] as Record<string, unknown> : {};
      const section = { ...reviewedSections[moduleId] };
      for (const field of module.fields) {
        // The existing specialist range/referral text is fixed conditional guidance,
        // not a claim that a test or repair was performed.
        if ((moduleId === "specialist_partner_referral" && (field.key === "indicativeRange" || field.key === "referralNotes")) || (moduleId === "recommendations_compliance" && field.key === "limitations")) continue;
        const value = given[field.key];
        const actual = typeof value === "string" ? value.trim() : "";
        if (actual && actual === field.defaultValue.trim() && field.defaultValue.trim()) return fail("report_template_text_unreviewed");
        section[field.key] = actual ? (normalized.sections[moduleId]?.[field.key] ?? "Not recorded") : "Not recorded";
      }
      reviewedSections[moduleId] = section;
    }
    if (!reportChecklist(normalized).ready) return fail("report_checklist_incomplete");
    if(reportLocationProblems(normalized,raw.locationDetails,raw.photos).length)return fail("report_location_incomplete");
    const bound = { ...normalized, sections: reviewedSections, orgId: invoice.orgId, billingEntity: invoice.business, jobId: invoice.jobId, propertySummary: invoice.address, agencyCompanyName: reportAgencyCompanyName(invoice.agencyCompanyName), reportNumber };
    const payload = buildDualPdfReadyPayload(bound);
    reportSnapshotHash = payload.snapshotHash;
    let rendered: Awaited<ReturnType<typeof renderPlumbingReportPdf>>;
    try { rendered = await renderPlumbingReportPdf(payload,evidence); } catch { return fail("report_pdf_render_failed"); }
    if (!rendered.ok) return fail(rendered.error);
    const reportProblem = inspectBundleAttachment(rendered.bytes, rendered.filename);
    if (reportProblem) return fail(reportProblem.error);
    if (rendered.sha256 === taxSha) return fail("attachment_hash_mismatch");
    report = rendered;
    const sizeProblem = bundleSizeGuard([{ bytes: taxBytes }, { bytes: report.bytes }]);
    if (sizeProblem) return fail(sizeProblem.error);
  } else if (selection.mode !== "invoice_only") return fail("attachment_choice_required");

  const manifest = {
    orgId: invoice.orgId, business: invoice.business, jobId: compactJobId(invoice.jobId),
    invoiceId: invoice.invoiceId, invoiceNumber: invoice.printedInvoiceNumber, version: invoice.version, address: invoice.address, agencyCompanyName: reportAgencyCompanyName(invoice.agencyCompanyName), recipient,
    selection: selection.mode, taxFilename, taxSha, taxBytes: taxBytes.byteLength,
    reportFilename: report?.filename ?? "", reportSha: report?.sha256 ?? "", reportBytes: report?.bytes.byteLength ?? 0,
    reportSnapshotHash,
  };
  const reviewHash = sha256Hex(canonicalJson(manifest));
  // Version + reviewed content key; not the older mutable source:<invoiceId> key.
  // Reuse the existing durable tax_invoice/companion storage contract if later authorized.
  const storeKey = `invoice-report-review:${invoice.invoiceId}:${reviewHash}`;
  const attachments: DurableAttachmentRecord[] = [{
    storeKey, kind: "tax_invoice", filename: taxFilename, contentType: "application/pdf",
    content: taxBytes, byteSize: taxBytes.byteLength, sha256: taxSha,
  }];
  if (report) attachments.push({
    storeKey, kind: "companion", filename: report.filename, contentType: "application/pdf",
    content: Buffer.from(report.bytes), byteSize: report.bytes.byteLength, sha256: report.sha256,
  });
  return { ok: true, liveSend: false, writesDatabase: false, reviewHash, reportSnapshotHash, reportNumber, attachments };
}

/** Before a send attempt, re-read the actual source and compare against the exact
 * pair the operator reviewed. A changed recipient, invoice PDF, report, or
 * version must be previewed again. No transport or persistence here. */
export async function verifyReviewedInvoiceReportBundle(
  input: { loadSource: () => Promise<VerifiedInvoiceBundleSource | null>; selection: InvoiceReportSelection; expectedReviewHash: string; confirmed: boolean; now?: Date; resolvePhotos?: (ids: readonly string[])=>Promise<BoundReportPhoto[]|null> },
): Promise<VerifiedInvoiceReportBundle> {
  if (!input.confirmed || !/^[a-f0-9]{64}$/.test(input.expectedReviewHash)) return fail("review_confirmation_required");
  let source: VerifiedInvoiceBundleSource | null;
  try { source = await input.loadSource(); } catch { return fail("invoice_source_unavailable"); }
  if (!source) return fail("invoice_source_unavailable");
  const current = await prepareVerifiedInvoiceReportBundle(source, input.selection, input.now,input.resolvePhotos);
  if (!current.ok) return current;
  if (current.reviewHash !== input.expectedReviewHash) return fail("review_changed");
  return current;
}
