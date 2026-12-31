import type { Business } from "@/lib/jobs-app/types";
import { printedInvoiceNumber, stageSuffix, type InvoiceKind } from "@/lib/platform/invoices/tokens";
import type { VerifiedInvoiceBundleSource } from "@/lib/platform/reports/plumbing/verified-invoice-bundle";
import { DUAL_PDF_BUNDLE_MAX_BYTES } from "@/lib/platform/reports/plumbing/bundle";
import { isPdfBytes, sha256PdfBytes } from "@/lib/platform/reports/plumbing/pdf";

type Request = { business: Business; jobId: string; invoiceNumber: string };
type Authority = {
  orgId: string; business: Business; jobId: string; invoiceId: string; invoiceNumber: string;
  liveVersion: string; alreadySent: boolean; inactive: boolean;
};
type Payment = { id: string; paidAt: string; sent: boolean; pdfId: string; invoiceType: string };
type Job = { business: Business; jobId: string; address: string; customer: string; pmEmail: string };
export type InvoiceReportReadDeps = {
  // Future authenticated server route must adapt existing authoritative record,
  // payment and job ownership readers. These are not client-supplied DTOs.
  readAuthority: (request: Request) => Promise<Authority | null>;
  readPayment: (request: Request) => Promise<Payment | null>;
  readJob: (request: Request) => Promise<Job | null>;
  readStoredPdf: (fileId: string, maxBytes: number) => Promise<Uint8Array | null>;
};
const compact = (id: string) => id.replace(/-/g, "").trim().toLowerCase();

export async function readVerifiedInvoiceReportSource(
  request: Request,
  deps: InvoiceReportReadDeps,
): Promise<{ ok: true; source: VerifiedInvoiceBundleSource } | { ok: false; reason: string }> {
  if (!request.jobId.trim() || !request.invoiceNumber.trim() || !["emoro", "emporo"].includes(request.business))
    return { ok: false, reason: "invoice_identity_required" };
  try {
    const [authority, payment, job] = await Promise.all([
      deps.readAuthority(request), deps.readPayment(request), deps.readJob(request),
    ]);
    if (!authority || !payment || !job || authority.business !== request.business || job.business !== request.business ||
      compact(authority.jobId) !== compact(request.jobId) || compact(job.jobId) !== compact(request.jobId) ||
      authority.invoiceNumber !== request.invoiceNumber || payment.id !== authority.invoiceId ||
      !authority.invoiceId.trim() || !authority.liveVersion.trim())
      return { ok: false, reason: "invoice_identity_unverified" };
    if (authority.inactive || authority.alreadySent || payment.sent || payment.paidAt.trim())
      return { ok: false, reason: "invoice_not_eligible" };
    const fileId = payment.pdfId.trim();
    if (!/^[A-Za-z0-9_-]{10,150}$/.test(fileId) || !job.address.trim() || !job.customer.trim())
      return { ok: false, reason: "invoice_source_unverified" };
    if (!Object.hasOwn(stageSuffix, payment.invoiceType)) return { ok: false, reason: "invoice_type_unverified" };
    const kind = payment.invoiceType as InvoiceKind;
    const prefix = request.business === "emoro" ? "EMB" : "EMP";
    const base = new RegExp(`^${prefix}_INV_\\d{4,}$`);
    const suffix = stageSuffix[kind];
    const alreadyPrinted = suffix && authority.invoiceNumber.endsWith(suffix);
    const baseNumber = alreadyPrinted ? authority.invoiceNumber.slice(0, -suffix.length) : authority.invoiceNumber;
    if (!base.test(baseNumber)) return { ok: false, reason: "invoice_number_unverified" };
    const printed = printedInvoiceNumber(baseNumber, kind);
    // Read ONLY the registered file ID, not a URL or an attachment submitted by the browser.
    const pdf = await deps.readStoredPdf(fileId, DUAL_PDF_BUNDLE_MAX_BYTES);
    if (!pdf || !isPdfBytes(pdf) || pdf.byteLength > DUAL_PDF_BUNDLE_MAX_BYTES)
      return { ok: false, reason: "invoice_pdf_unverified" };
    return { ok: true, source: {
      orgId: authority.orgId, business: authority.business, jobId: authority.jobId, invoiceId: authority.invoiceId,
      printedInvoiceNumber: printed, version: authority.liveVersion,
      address: job.address, agencyCompanyName: job.customer, recipient: job.pmEmail,
      taxPdf: Buffer.from(pdf), taxSha256: sha256PdfBytes(pdf),
    } };
  } catch {
    return { ok: false, reason: "invoice_source_unavailable" };
  }
}
