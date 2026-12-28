import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { loadJob } from "@/lib/jobs-app/job-record";
import { invoiceMailSubject, invoiceMailDate } from "@/lib/platform/billing/invoice-mail";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { bindOwnerActor } from "@/lib/platform/gmail-production/auth";
import { createInvoiceSendApproval, readInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionStage2ProbeEnabled,
} from "@/lib/platform/gmail-production/flags";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  cancelProductionGmailSend,
  dispatchProductionGmailSend,
  enqueueProductionGmailSend,
  probeProductionGmailReadiness,
  recoverUnknownProductionSend,
} from "@/lib/platform/gmail-production/production-send";
import { createProductionGmailReconcileClient } from "@/lib/platform/gmail-production/reconcile-client";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { loadAuthoritativeInvoiceRecord, loadAuthoritativeInvoiceSource } from "@/lib/platform/gmail-production/source-record";
import { readEmailOutbox } from "@/lib/platform/outbox/store";

export const maxDuration = 60;

function disabled(mode: string): Response {
  return drawingsJson({ ok: false, mode, sent: false, reason: "disabled", message: "Production Gmail is off. Nothing was sent." }, 403);
}

function clientPayloadPresent(input: Record<string, unknown>): boolean {
  return input.taxInvoicePdfBase64 !== undefined
    || input.companionPdfBase64 !== undefined
    || input.text !== undefined
    || input.invoiceVersion !== undefined
    || input.scheduledSendAt !== undefined
    || input.from !== undefined
    || input.to !== undefined
    || input.taxPdfSha256 !== undefined;
}

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const input = body ?? {};
  const mode = typeof input.mode === "string" ? input.mode : "";
  const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
  const invoiceNumber = typeof input.invoiceNumber === "string" ? input.invoiceNumber.trim() : "";

  if (mode === "probe") {
    if (!invoiceGmailProductionStage2ProbeEnabled()) return disabled(mode);
    const opened = await openBillingQuery();
    if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
    const owner = bindOwnerActor({
      session: user,
      record: {
        orgId: "oro",
        business: "emoro",
        invoiceId: "probe",
        invoiceNumber: "TEST_INV_S1",
        notionId: "",
        rootInvoiceId: "probe",
        liveVersion: "1",
      },
    });
    if (!owner.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, owner.status);
    const probed = await probeProductionGmailReadiness({
      query: opened.query,
      gmail: createProductionGmailReconcileClient({}),
      probeMessageId: typeof input.probeMessageId === "string" ? input.probeMessageId : "",
    });
    return drawingsJson(probed, probed.ok ? 200 : 403);
  }

  if (!jobId || !invoiceNumber) {
    return drawingsJson({ ok: false, message: "Choose the job and invoice." }, 400);
  }
  const opened = await openBillingQuery();
  if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
  const loaded = await loadAuthoritativeInvoiceRecord({ query: opened.query, jobId, invoiceNumber });
  if (!loaded.ok) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 404);
  const bound = bindOwnerActor({
    session: user,
    record: loaded.record,
    clientOrgId: input.orgId,
    clientBusiness: input.business,
    clientApproved: input.approved,
  });
  if (!bound.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, bound.status);

  if (mode === "approve") {
    if (!invoiceGmailProductionApprovalEnabled()) return disabled(mode);
    if (clientPayloadPresent(input)) {
      return drawingsJson({ ok: false, reason: "client_payload_rejected", message: "Client PDFs, text, and versions are rejected." }, 400);
    }
    const job = await loadJob(bound.record.business, jobId).catch(() => null);
    const source = await loadAuthoritativeInvoiceSource({
      query: opened.query,
      jobId,
      invoiceNumber,
      pmEmail: job && job.ok ? job.job.pmEmail : "",
      subject: invoiceMailSubject({
        address: job && job.ok ? job.job.address : "",
        date: invoiceMailDate(""),
        company: bound.record.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
      }),
      bodyText: "Please find the tax invoice attached.",
    });
    if (!source.ok) return drawingsJson({ ok: false, reason: source.reason }, 409);
    const created = await createInvoiceSendApproval({
      query: opened.query,
      orgId: bound.actor.orgId,
      business: source.source.business,
      invoiceId: source.source.invoiceId,
      invoiceNumber: source.source.invoiceNumber,
      invoiceVersion: source.source.liveVersion,
      rootInvoiceId: source.source.rootInvoiceId,
      taxPdfSha256: source.source.taxSha256,
      companionPdfSha256: source.source.companionSha256,
      fromHeader: source.source.fromHeader,
      toHeader: source.source.recipient,
      subject: source.source.subject,
      bodySha256: bodySha256(source.source.bodyText),
      bodyText: source.source.bodyText,
      sendMode: source.source.sendMode,
      notionId: source.source.notionId,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      authorizedBy: bound.actor.email,
    });
    return drawingsJson({ ok: created.ok, approvalId: created.ok ? created.approval.id : "", reason: created.ok ? "" : created.reason }, created.ok ? 200 : 409);
  }

  if (mode === "enqueue") {
    if (!invoiceGmailProductionSendEnabled()) return disabled(mode);
    if (clientPayloadPresent(input)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const approval = await readInvoiceSendApproval(opened.query, typeof input.approvalId === "string" ? input.approvalId : "");
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const queued = await enqueueProductionGmailSend({
      query: opened.query,
      approvalId: approval.id,
      actorEmail: bound.actor.email,
      jobId,
    });
    return drawingsJson(queued, queued.ok ? 200 : 409);
  }

  if (mode === "cancel" || mode === "revoke") {
    if (!invoiceGmailProductionApprovalEnabled() && !invoiceGmailProductionSendEnabled()) return disabled(mode);
    const approvalId = typeof input.approvalId === "string" ? input.approvalId : "";
    const outboxId = typeof input.outboxId === "string" ? input.outboxId : "";
    if (outboxId) {
      const row = await readEmailOutbox(opened.query, outboxId);
      if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
        return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
      }
      const canceled = await cancelProductionGmailSend({
        query: opened.query,
        outboxId,
        actorEmail: bound.actor.email,
        business: bound.record.business,
        invoiceId: bound.record.invoiceId,
      });
      return drawingsJson(canceled, canceled.ok ? 200 : 409);
    }
    const approval = approvalId ? await readInvoiceSendApproval(opened.query, approvalId) : null;
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const revoked = await revokeInvoiceSendApproval({ query: opened.query, approvalId });
    return drawingsJson({ ok: revoked, revoked }, revoked ? 200 : 409);
  }

  if (mode === "gate") {
    if (!invoiceGmailProductionSendEnabled()) return disabled(mode);
    await writeLiveSendGate({
      query: opened.query,
      business: bound.record.business,
      sendEnabled: input.sendEnabled === true,
      revoked: input.revoked === true,
      updatedBy: bound.actor.email,
    });
    return drawingsJson({ ok: true, sendEnabled: input.sendEnabled === true, revoked: input.revoked === true });
  }

  if (mode === "send" || mode === "dispatch") {
    if (!invoiceGmailProductionSendEnabled()) return disabled(mode);
    if (clientPayloadPresent(input)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const sent = await dispatchProductionGmailSend({
      query: opened.query,
      outboxId: typeof input.outboxId === "string" ? input.outboxId : "",
      approvalId: typeof input.approvalId === "string" ? input.approvalId : "",
      actorEmail: bound.actor.email,
    });
    if (sent.row && (sent.row.invoiceId !== bound.record.invoiceId || sent.row.business !== bound.record.business)) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    return drawingsJson(sent, sent.ok ? 200 : 409);
  }

  if (mode === "reconcile") {
    if (!invoiceGmailProductionReconcileEnabled()) return disabled(mode);
    const outboxId = typeof input.outboxId === "string" ? input.outboxId : "";
    const row = outboxId ? await readEmailOutbox(opened.query, outboxId) : null;
    if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const recovered = await recoverUnknownProductionSend({
      query: opened.query,
      outboxId,
      gmail: createProductionGmailReconcileClient({}),
      actorEmail: bound.actor.email,
      business: bound.record.business,
      invoiceId: bound.record.invoiceId,
    });
    return drawingsJson(recovered, recovered.ok ? 200 : 409);
  }

  return drawingsJson({ ok: false, message: "That request was not valid." }, 400);
}
