import {readCatalogueReceiptProof,verifyCatalogueReceiptBytes} from "@/lib/platform/invoices/catalogue-delivery-proof";
import {invoiceDocJson} from "@/lib/platform/drive/invoice-template";
import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { loadJob } from "@/lib/jobs-app/job-record";
import { loadInvoicePayment } from "@/lib/platform/billing/invoice-doc";
import { loadAuthoritativeInvoiceRecord } from "@/lib/platform/gmail-production/source-record";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import { extractA9PdfText, parseA9StructuredInvoiceContent } from "@/lib/platform/invoices/a9-document-content";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { dollarsToCents } from "@/lib/platform/service-catalogue/money";
import { recentInvoiceFolder } from "@/lib/platform/drive/quote-pdf";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import { readVerifiedInvoiceReportSource } from "@/lib/platform/reports/plumbing/verified-invoice-source";
import type { VerifiedInvoiceBundleSource } from "@/lib/platform/reports/plumbing/verified-invoice-bundle";

export async function readBoundInvoicePdf(input: {
  token: string; business: Business; fileId: string; maxBytes: number; fetchImpl: typeof fetch;
}): Promise<Uint8Array | null> {
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(input.fileId) || !input.token || !Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) return null;
  const endpoint = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}`;
  const headers = { authorization: `Bearer ${input.token}` };
  try {
    const metadata = await input.fetchImpl(endpoint + "?fields=id,mimeType,size,parents,trashed&supportsAllDrives=true", {
      method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(20000),
    });
    if (!metadata.ok) return null;
    const info = await metadata.json() as { id?: string; mimeType?: string; size?: string; parents?: string[]; trashed?: boolean };
    const size = Number(info.size);
    if (info.id !== input.fileId || info.mimeType !== "application/pdf" || info.trashed !== false || !Array.isArray(info.parents) ||
      info.parents.length !== 1 || info.parents[0] !== recentInvoiceFolder[input.business] || !Number.isSafeInteger(size) || size < 8 || size > input.maxBytes) return null;
    const response = await input.fetchImpl(endpoint + "?alt=media&supportsAllDrives=true", {
      method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(30000),
    });
    if (!response.ok || !response.body || (response.headers.get("content-type") ?? "").split(";")[0]?.trim() !== "application/pdf") return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > input.maxBytes || total > size) { await reader.cancel(); return null; }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    if (total !== size) return null;
    return Buffer.concat(chunks, total);
  } catch { return null; }
}

const compact = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Initial live-adapter scope: a verified General invoice, not installments.
 * This is only preparation; it cannot write an invoice, publish or send.
 * The routing caller still must authenticate and enforce the N2 financial hold.
 */
export async function readGeneralInvoiceForReport(input: {
  query: Query; business: Business; jobId: string; invoiceNumber: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; source: VerifiedInvoiceBundleSource } | { ok: false; reason: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let verifiedAmount = "";
  const request = { business: input.business, jobId: input.jobId, invoiceNumber: input.invoiceNumber };
  const loaded = await readVerifiedInvoiceReportSource(request, {
    readAuthority: async () => {
      const result = await loadAuthoritativeInvoiceRecord({ query: input.query, jobId: input.jobId, invoiceNumber: input.invoiceNumber });
      if (!result.ok || result.record.isSynthetic || result.record.business !== input.business) return null;
      const guard = await assertInvoiceSendAllowed(input.query, {
        notionId: result.record.notionId, business: input.business, invoiceNumber: input.invoiceNumber,
        lifecycleVersion: Number(result.record.liveVersion),
      });
      if (!guard.ok) return null;
      verifiedAmount = guard.amountExGst;
      return result.record;
    },
    readPayment: async () => {
      const payment = await loadInvoicePayment({ query: input.query, jobId: input.jobId, number: input.invoiceNumber });
      return payment?.invoiceType === "general" ? payment : null;
    },
    readJob: async () => {
      const result = await loadJob(input.business, input.jobId, fetchImpl, input.query);
      return result.ok ? result.job : null;
    },
    readStoredPdf: async (fileId, maxBytes) => {
      const token = await driveFullAccessToken(fetchImpl);
      if (!token) return null;
      return readBoundInvoicePdf({ token, business: input.business, fileId, maxBytes, fetchImpl });
    },
  });
  if (!loaded.ok) return loaded;
  try {
    const catalogue=await readCatalogueReceiptProof(input.query,{business:input.business,jobId:input.jobId,number:input.invoiceNumber});
    if(catalogue){
      const token=await driveFullAccessToken(fetchImpl);
      if(!token||catalogue.invoiceId!==loaded.source.invoiceId||catalogue.amountEx!==verifiedAmount||catalogue.pdfSha256!==loaded.source.taxSha256)return {ok:false,reason:"catalogue_pdf_proof_mismatch"};
      await verifyCatalogueReceiptBytes(input.query,{business:input.business,jobId:input.jobId,number:input.invoiceNumber},catalogue,loaded.source.taxPdf,await invoiceDocJson(token,catalogue.docId,fetchImpl));
    }
    const text = await extractA9PdfText(loaded.source.taxPdf);
    const invoice = parseA9StructuredInvoiceContent(text, "general");
    const money = catalogue?{ex:catalogue.amountEx,gst:catalogue.gst,inc:catalogue.amountInc}:deriveMoney(verifiedAmount);
    if (!money || invoice.business !== loaded.source.business || invoice.invoiceNumber !== loaded.source.printedInvoiceNumber ||
      invoice.amountExGstCents !== dollarsToCents(money.ex) ||
      invoice.gstCents !== dollarsToCents(money.gst) ||
      invoice.amountIncGstCents !== dollarsToCents(money.inc) ||
      !compact(text).includes(compact(loaded.source.address))) return { ok: false, reason: "invoice_pdf_content_mismatch" };
  } catch { return { ok: false, reason: "invoice_pdf_content_unverified" }; }
  return loaded;
}
