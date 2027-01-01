import { PDFDocument } from "pdf-lib";
import type { BoundReportPhoto } from "@/lib/jobs-app/photo-drive";
import type { Business } from "@/lib/jobs-app/types";
import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import { bundleSizeGuard, inspectBundleAttachment, DUAL_PDF_BUNDLE_MAX_BYTES } from "@/lib/platform/reports/plumbing/bundle";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import { sha256PdfBytes, taxInvoicePdfFilename } from "@/lib/platform/reports/plumbing/pdf";
import { prepareVerifiedReportArtifact } from "@/lib/platform/reports/plumbing/verified-report-artifact";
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
function reportRef(invoice: VerifiedInvoiceBundleSource): string {
  // One companion report per printed invoice version, no second numbering counter.
  // Do not strip deposit / stage / final suffixes.
  return invoice.printedInvoiceNumber.replace("_INV_", "_RPT_");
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
    reportNumber = reportRef(invoice);
    const prepared = await prepareVerifiedReportArtifact(invoice,selection.draft,reportNumber,now,resolvePhotos);
    if(!prepared.ok)return prepared;
    reportSnapshotHash=prepared.reportSnapshotHash;
    const rendered=prepared.report;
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
