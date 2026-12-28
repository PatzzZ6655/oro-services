import { drawingsJson } from "@/lib/draw/http";
import type { Query } from "@/lib/jobs/queries";
import type { StaffSession } from "@/lib/auth/session";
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
  type ProductionSendTransport,
} from "@/lib/platform/gmail-production/production-send";
import { createProductionGmailReconcileClient } from "@/lib/platform/gmail-production/reconcile-client";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { loadAuthoritativeInvoiceRecord, loadAuthoritativeInvoiceSource } from "@/lib/platform/gmail-production/source-record";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";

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

export async function handleInvoiceGmailRequest(input: {
  session: StaffSession;
  body: Record<string, unknown>;
  query: Query;
  env?: Record<string, string | undefined>;
  transport?: ProductionSendTransport;
  gmail?: GmailReconcileClient;
  now?: Date;
}): Promise<Response> {
  const env = input.env ?? process.env;
  const body = input.body;
  const mode = typeof body.mode === "string" ? body.mode : "";
  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  const invoiceNumber = typeof body.invoiceNumber === "string" ? body.invoiceNumber.trim() : "";

  if (mode === "probe") {
    if (!invoiceGmailProductionStage2ProbeEnabled(env)) return disabled(mode);
    const owner = bindOwnerActor({
      session: input.session,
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
      query: input.query,
      gmail: input.gmail ?? createProductionGmailReconcileClient({}),
      probeMessageId: typeof body.probeMessageId === "string" ? body.probeMessageId : "",
      env,
    });
    return drawingsJson(probed, probed.overallOk ? 200 : 403);
  }

  if (!jobId || !invoiceNumber) {
    return drawingsJson({ ok: false, message: "Choose the job and invoice." }, 400);
  }
  const loaded = await loadAuthoritativeInvoiceRecord({ query: input.query, jobId, invoiceNumber });
  if (!loaded.ok) {
    const status = loaded.reason === "ambiguous_invoice_lookup" ? 409 : 404;
    return drawingsJson({ ok: false, reason: loaded.reason, message: "The invoice record could not be read." }, status);
  }
  const bound = bindOwnerActor({
    session: input.session,
    record: loaded.record,
    clientOrgId: body.orgId,
    clientBusiness: body.business,
    clientApproved: body.approved,
  });
  if (!bound.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, bound.status);

  if (mode === "approve") {
    if (!invoiceGmailProductionApprovalEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) {
      return drawingsJson({ ok: false, reason: "client_payload_rejected", message: "Client PDFs, text, and versions are rejected." }, 400);
    }
    const source = await loadAuthoritativeInvoiceSource({
      query: input.query,
      jobId,
      invoiceNumber,
      env,
    });
    if (!source.ok) return drawingsJson({ ok: false, reason: source.reason }, 409);
    const created = await createInvoiceSendApproval({
      query: input.query,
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
      expiresAt: new Date((input.now ?? new Date()).getTime() + 15 * 60 * 1000),
      authorizedBy: bound.actor.email,
    });
    return drawingsJson({ ok: created.ok, approvalId: created.ok ? created.approval.id : "", reason: created.ok ? "" : created.reason }, created.ok ? 200 : 409);
  }

  if (mode === "enqueue") {
    if (!invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const approval = await readInvoiceSendApproval(input.query, typeof body.approvalId === "string" ? body.approvalId : "");
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const queued = await enqueueProductionGmailSend({
      query: input.query,
      approvalId: approval.id,
      actorEmail: bound.actor.email,
      jobId,
      env,
      now: input.now,
    });
    return drawingsJson(queued, queued.ok ? 200 : 409);
  }

  if (mode === "cancel" || mode === "revoke") {
    if (!invoiceGmailProductionApprovalEnabled(env) && !invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    const approvalId = typeof body.approvalId === "string" ? body.approvalId : "";
    const outboxId = typeof body.outboxId === "string" ? body.outboxId : "";
    if (outboxId) {
      const row = await readEmailOutbox(input.query, outboxId);
      if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
        return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
      }
      const canceled = await cancelProductionGmailSend({
        query: input.query,
        outboxId,
        actorEmail: bound.actor.email,
        business: bound.record.business,
        invoiceId: bound.record.invoiceId,
        now: input.now,
      });
      return drawingsJson(canceled, canceled.ok ? 200 : 409);
    }
    const approval = approvalId ? await readInvoiceSendApproval(input.query, approvalId) : null;
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const revoked = await revokeInvoiceSendApproval({ query: input.query, approvalId, now: input.now });
    return drawingsJson({ ok: revoked, revoked }, revoked ? 200 : 409);
  }

  if (mode === "gate") {
    if (!invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    await writeLiveSendGate({
      query: input.query,
      business: bound.record.business,
      sendEnabled: body.sendEnabled === true,
      revoked: body.revoked === true,
      updatedBy: bound.actor.email,
    });
    return drawingsJson({ ok: true, sendEnabled: body.sendEnabled === true, revoked: body.revoked === true });
  }

  if (mode === "send" || mode === "dispatch") {
    if (!invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const sent = await dispatchProductionGmailSend({
      query: input.query,
      outboxId: typeof body.outboxId === "string" ? body.outboxId : "",
      approvalId: typeof body.approvalId === "string" ? body.approvalId : "",
      actorEmail: bound.actor.email,
      orgId: bound.actor.orgId,
      business: bound.record.business,
      invoiceId: bound.record.invoiceId,
      rootInvoiceId: bound.record.rootInvoiceId,
      jobId,
      env,
      now: input.now,
      transport: input.transport,
    });
    if (sent.reason === "ownership_mismatch" || sent.reason === "approval_owner_mismatch") {
      return drawingsJson({ ok: false, reason: sent.reason }, 403);
    }
    return drawingsJson(sent, sent.ok ? 200 : 409);
  }

  if (mode === "reconcile") {
    if (!invoiceGmailProductionReconcileEnabled(env)) return disabled(mode);
    const outboxId = typeof body.outboxId === "string" ? body.outboxId : "";
    const row = outboxId ? await readEmailOutbox(input.query, outboxId) : null;
    if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const recovered = await recoverUnknownProductionSend({
      query: input.query,
      outboxId,
      gmail: input.gmail ?? createProductionGmailReconcileClient({}),
      actorEmail: bound.actor.email,
      business: bound.record.business,
      invoiceId: bound.record.invoiceId,
      env,
      now: input.now,
    });
    return drawingsJson(recovered, recovered.ok ? 200 : 409);
  }

  return drawingsJson({ ok: false, message: "That request was not valid." }, 400);
}
