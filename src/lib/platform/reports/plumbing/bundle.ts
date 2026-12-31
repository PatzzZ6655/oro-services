import { invoiceSaveTarget, renderInvoicePreview } from "@/lib/platform/invoices/pdf";
import { draftInvoiceNumber } from "@/lib/platform/invoices/editor/entities";
import { planEmailOutboxEnqueue } from "@/lib/platform/outbox/enqueue";
import { emailOutboxIdempotencyKey } from "@/lib/platform/outbox/idempotency";
import { undoWindowOpen } from "@/lib/platform/outbox/schedule";
import { UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import {
  isPdfBytes,
  plumbingReportPdfFilename,
  renderPlumbingReportPdf,
  sha256PdfBytes,
  taxInvoicePdfFilename,
} from "@/lib/platform/reports/plumbing/pdf";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import type { PlumbingReportDraft } from "@/lib/platform/reports/plumbing/types";

/** Combined attachment bytes before base64 expansion. */
export const DUAL_PDF_BUNDLE_MAX_BYTES = 15 * 1024 * 1024;

export const DUAL_PDF_BUNDLE_CHANNEL = "plumbing_report_bundle";

export type DualPdfAttachmentRole = "tax_invoice_pdf" | "plumbing_report_pdf";

export type DualPdfAttachmentManifest = {
  role: DualPdfAttachmentRole;
  filename: string;
  contentType: "application/pdf";
  byteSize: number;
  sha256: string;
};

export type DualPdfInvoiceCompanion = {
  invoiceNumber: string;
  customer: string;
  address: string;
  description: string;
  amountEx: string;
  gst: string;
  total: string;
  due: string;
};

export type DualPdfBundleSuccess = {
  ok: true;
  draftOnly: true;
  dryRun: true;
  liveSend: false;
  writesDatabase: false;
  mergeLayouts: false;
  attachmentCount: 1 | 2;
  attachments: DualPdfAttachmentManifest[];
  plumbingReportOmittedReason: string;
  totalByteSize: number;
  maxByteSize: number;
  outbox: EmailOutboxRow;
  undoOpen: boolean;
  undoWindowMs: number;
  scheduledSendAt: string;
  message: string;
};

export type DualPdfBundleFailure = {
  ok: false;
  draftOnly: true;
  dryRun: true;
  liveSend: false;
  writesDatabase: false;
  status: 422;
  error: string;
  message: string;
  plumbingReportOmittedReason: string;
};

export type DualPdfBundleResult = DualPdfBundleSuccess | DualPdfBundleFailure;

export type DualPdfBundleInput = {
  draft: PlumbingReportDraft;
  invoice?: Partial<DualPdfInvoiceCompanion>;
  recipientEmail?: string;
  now?: Date;
  /** Test seam for empty, invalid, or oversized attachment guards. */
  invoicePdfBytes?: Uint8Array;
  reportPdfBytes?: Uint8Array;
};

function text(value: unknown, max = 240): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function parseDualPdfInvoiceCompanion(
  draft: PlumbingReportDraft,
  input: unknown,
): DualPdfInvoiceCompanion {
  const row = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const invoiceNumber = text(row.invoiceNumber, 80) || draftInvoiceNumber(draft.billingEntity);
  return {
    invoiceNumber,
    customer: text(row.customer, 200) || draft.agencyCompanyName || "Agency",
    address: text(row.address, 300) || draft.propertySummary || "No address",
    description: text(row.description, 400) || draft.findingsSummary || "Plumbing attendance",
    amountEx: text(row.amountEx, 40) || "0.00",
    gst: text(row.gst, 40) || "0.00",
    total: text(row.total, 40) || "0.00",
    due: text(row.due, 40) || draft.inspectionDate,
  };
}

function fail(error: string, message: string, omitted = ""): DualPdfBundleFailure {
  return {
    ok: false,
    draftOnly: true,
    dryRun: true,
    liveSend: false,
    writesDatabase: false,
    status: 422,
    error,
    message,
    plumbingReportOmittedReason: omitted,
  };
}

export function inspectBundleAttachment(bytes: Uint8Array, filename: string): DualPdfBundleFailure | null {
  if (!filename.trim()) return fail("invalid_attachment", "An attachment filename is required.");
  if (bytes.byteLength === 0) return fail("empty_attachment", `${filename} is empty.`);
  if (!isPdfBytes(bytes)) return fail("invalid_attachment", `${filename} is not a valid PDF.`);
  return null;
}

export function bundleSizeGuard(attachments: readonly { bytes: Uint8Array }[]): DualPdfBundleFailure | null {
  const total = attachments.reduce((sum, item) => sum + item.bytes.byteLength, 0);
  if (total > DUAL_PDF_BUNDLE_MAX_BYTES) {
    return fail(
      "attachment_too_large",
      `Combined PDF attachments exceed ${DUAL_PDF_BUNDLE_MAX_BYTES} bytes before base64 expansion.`,
    );
  }
  return null;
}

async function renderCompanionInvoicePdf(
  draft: PlumbingReportDraft,
  invoice: DualPdfInvoiceCompanion,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const target = invoiceSaveTarget({
    business: draft.billingEntity,
    printed: invoice.invoiceNumber,
    address: invoice.address,
    issueDate: draft.inspectionDate,
  });
  const bytes = await renderInvoicePreview({
    business: draft.billingEntity,
    printed: invoice.invoiceNumber,
    customer: invoice.customer,
    address: invoice.address,
    description: invoice.description,
    amountEx: invoice.amountEx,
    gst: invoice.gst,
    total: invoice.total,
    due: invoice.due,
    folder: target.folder,
    fileName: target.fileName,
  });
  return { bytes, filename: taxInvoicePdfFilename(invoice.invoiceNumber) };
}

function manifest(role: DualPdfAttachmentRole, filename: string, bytes: Uint8Array): DualPdfAttachmentManifest {
  return {
    role,
    filename,
    contentType: "application/pdf",
    byteSize: bytes.byteLength,
    sha256: sha256PdfBytes(bytes),
  };
}

/**
 * Dry-run Dual-PDF email bundle. Plans the 10-minute undo-send hold in memory.
 * Never writes Neon, never calls Gmail SMTP, and never merges Tax Invoice layouts.
 */
export async function planDualPdfEmailBundle(input: DualPdfBundleInput): Promise<DualPdfBundleResult> {
  const now = input.now ?? new Date();
  const draft = input.draft;
  const preview = buildDualPdfReadyPayload(draft);
  const invoice = parseDualPdfInvoiceCompanion(draft, input.invoice);
  const recipient = text(input.recipientEmail, 200) || "preview@orosvc.local";
  const omittedReason = draft.reportMode === "none" ? HANDYMAN_NO_FORMAL_REPORT_NOTICE : "";

  const invoicePdf = input.invoicePdfBytes
    ? { bytes: input.invoicePdfBytes, filename: taxInvoicePdfFilename(invoice.invoiceNumber) }
    : await renderCompanionInvoicePdf(draft, invoice);
  const invoiceProblem = inspectBundleAttachment(invoicePdf.bytes, invoicePdf.filename);
  if (invoiceProblem) return invoiceProblem;

  const files: { role: DualPdfAttachmentRole; filename: string; bytes: Uint8Array }[] = [
    { role: "tax_invoice_pdf", filename: invoicePdf.filename, bytes: invoicePdf.bytes },
  ];

  if (draft.reportMode === "formal") {
    let reportBytes = input.reportPdfBytes;
    let reportFilename = plumbingReportPdfFilename(draft.reportNumber,draft.trade);
    if (!reportBytes) {
      const reportPdf = await renderPlumbingReportPdf(preview);
      if (!reportPdf.ok) {
        return fail(reportPdf.error, reportPdf.message, reportPdf.message);
      }
      reportBytes = reportPdf.bytes;
      reportFilename = reportPdf.filename;
    }
    const reportProblem = inspectBundleAttachment(reportBytes, reportFilename);
    if (reportProblem) return reportProblem;
    files.push({
      role: "plumbing_report_pdf",
      filename: reportFilename,
      bytes: reportBytes,
    });
  }

  const sizeProblem = bundleSizeGuard(files);
  if (sizeProblem) return sizeProblem;

  const attachments = files.map((file) => manifest(file.role, file.filename, file.bytes));
  const totalByteSize = attachments.reduce((sum, item) => sum + item.byteSize, 0);
  const outbox = planEmailOutboxEnqueue({
    business: draft.billingEntity,
    channel: DUAL_PDF_BUNDLE_CHANNEL,
    jobId: draft.jobId || null,
    invoiceId: invoice.invoiceNumber,
    idempotencyKey: emailOutboxIdempotencyKey({
      business: draft.billingEntity,
      channel: DUAL_PDF_BUNDLE_CHANNEL,
      jobId: draft.jobId,
      invoiceId: invoice.invoiceNumber,
      purpose: "undo-preview",
      recipient,
    }),
    payload: {
      draftOnly: true,
      dryRun: true,
      liveSend: false,
      writesDatabase: false,
      mergeLayouts: false,
      reportNumber: draft.reportNumber,
      reportMode: draft.reportMode,
      attachments,
      plumbingReportOmittedReason: omittedReason,
    },
  }, now, "draft-plumbing-report-bundle");

  return {
    ok: true,
    draftOnly: true,
    dryRun: true,
    liveSend: false,
    writesDatabase: false,
    mergeLayouts: false,
    attachmentCount: attachments.length === 2 ? 2 : 1,
    attachments,
    plumbingReportOmittedReason: omittedReason,
    totalByteSize,
    maxByteSize: DUAL_PDF_BUNDLE_MAX_BYTES,
    outbox,
    undoOpen: undoWindowOpen(outbox, now),
    undoWindowMs: UNDO_SEND_WINDOW_MS,
    scheduledSendAt: outbox.scheduledSendAt,
    message: attachments.length === 2
      ? "Dry-run bundle staged with Tax Invoice PDF and Plumbing Report PDF. Nothing was emailed."
      : "Dry-run bundle staged with Tax Invoice PDF only. Nothing was emailed.",
  };
}
