import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { loadJob } from "@/lib/jobs-app/job-record";
import { isBusiness } from "@/lib/jobs-app/types";
import { loadInvoicePayment } from "@/lib/platform/billing/invoice-doc";
import { invoiceMailSubject } from "@/lib/platform/billing/invoice-mail";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { bindServerActor } from "@/lib/platform/gmail-production/auth";
import { createInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
} from "@/lib/platform/gmail-production/flags";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { dispatchProductionGmailSend, recoverUnknownProductionSend } from "@/lib/platform/gmail-production/production-send";
import { createProductionGmailReconcileClient } from "@/lib/platform/gmail-production/reconcile-client";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";

export const maxDuration = 60;

function disabled(mode: string): Response {
  return drawingsJson({ ok: false, mode, sent: false, reason: "disabled", message: "Production Gmail is off. Nothing was sent." }, 403);
}

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const input = body ?? {};
  const mode = typeof input.mode === "string" ? input.mode : "";
  const business = input.business;
  const invoiceNumber = typeof input.invoiceNumber === "string" ? input.invoiceNumber.trim() : "";
  const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
  if (!isBusiness(business) || !invoiceNumber) {
    return drawingsJson({ ok: false, message: "Choose the company and invoice." }, 400);
  }
  const bound = bindServerActor({
    session: user,
    business,
    invoiceNumber,
    clientOrgId: input.orgId,
    clientApproved: input.approved,
    clientFrom: input.from,
    clientTo: input.to,
    clientTaxSha256: input.taxPdfSha256,
  });
  if (!bound.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, 403);

  if (mode === "approve") {
    if (!invoiceGmailProductionApprovalEnabled()) return disabled(mode);
    if (!jobId) return drawingsJson({ ok: false, message: "Choose a job." }, 400);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    const payment = await loadInvoicePayment({ query: opened.query, jobId, number: invoiceNumber }).catch(() => null);
    if (!payment) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 404);
    const loaded = await loadJob(business, jobId).catch(() => null);
    const toHeader = loaded && loaded.ok ? loaded.job.pmEmail.trim() : "";
    if (!toHeader.includes("@")) return drawingsJson({ ok: false, message: "This job has no property manager email." }, 400);
    const tax = typeof input.taxInvoicePdfBase64 === "string" ? Buffer.from(input.taxInvoicePdfBase64, "base64") : Buffer.alloc(0);
    const companion = typeof input.companionPdfBase64 === "string" ? Buffer.from(input.companionPdfBase64, "base64") : Buffer.alloc(0);
    const text = typeof input.text === "string" ? input.text : "";
    if (tax.byteLength < 4 || companion.byteLength < 4 || !text) {
      return drawingsJson({ ok: false, message: "The approval payload is incomplete." }, 400);
    }
    const created = await createInvoiceSendApproval({
      query: opened.query,
      business,
      invoiceId: payment.id,
      invoiceNumber,
      invoiceVersion: payment.issueDate || "1",
      taxPdfSha256: sha256PdfBytes(tax),
      companionPdfSha256: sha256PdfBytes(companion),
      fromHeader: productionSendAs(business).header,
      toHeader,
      ccHeader: "",
      bccHeader: "",
      subject: invoiceMailSubject({
        address: loaded && loaded.ok ? loaded.job.address : "",
        date: payment.issueDate,
        company: productionSendAs(business).displayName,
        type: payment.invoiceType,
      }),
      bodySha256: bodySha256(text),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      authorizedBy: bound.actor.email,
    });
    return drawingsJson({ ok: created.ok, approvalId: created.ok ? created.approval.id : "", reason: created.ok ? "" : created.reason }, created.ok ? 200 : 409);
  }

  if (mode === "revoke") {
    if (!invoiceGmailProductionApprovalEnabled()) return disabled(mode);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    const approvalId = typeof input.approvalId === "string" ? input.approvalId : "";
    const revoked = approvalId ? await revokeInvoiceSendApproval({ query: opened.query, approvalId }) : false;
    return drawingsJson({ ok: revoked, revoked }, revoked ? 200 : 409);
  }

  if (mode === "gate") {
    if (!invoiceGmailProductionSendEnabled()) return disabled(mode);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    await writeLiveSendGate({
      query: opened.query,
      business,
      sendEnabled: input.sendEnabled === true,
      revoked: input.revoked === true,
      updatedBy: bound.actor.email,
    });
    return drawingsJson({ ok: true, sendEnabled: input.sendEnabled === true, revoked: input.revoked === true });
  }

  if (mode === "send") {
    if (!invoiceGmailProductionSendEnabled()) return disabled(mode);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    const tax = typeof input.taxInvoicePdfBase64 === "string" ? Buffer.from(input.taxInvoicePdfBase64, "base64") : Buffer.alloc(0);
    const companion = typeof input.companionPdfBase64 === "string" ? Buffer.from(input.companionPdfBase64, "base64") : Buffer.alloc(0);
    const sent = await dispatchProductionGmailSend({
      query: opened.query,
      approvalId: typeof input.approvalId === "string" ? input.approvalId : "",
      actorEmail: bound.actor.email,
      invoiceVersion: typeof input.invoiceVersion === "string" ? input.invoiceVersion : "",
      taxInvoicePdf: tax,
      companionPdf: companion,
      text: typeof input.text === "string" ? input.text : "",
    });
    return drawingsJson(sent, sent.ok ? 200 : 409);
  }

  if (mode === "reconcile") {
    if (!invoiceGmailProductionReconcileEnabled()) return disabled(mode);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    const recovered = await recoverUnknownProductionSend({
      query: opened.query,
      outboxId: typeof input.outboxId === "string" ? input.outboxId : "",
      gmail: createProductionGmailReconcileClient({}),
    });
    return drawingsJson(recovered, recovered.ok ? 200 : 409);
  }

  return drawingsJson({ ok: false, message: "That request was not valid." }, 400);
}
