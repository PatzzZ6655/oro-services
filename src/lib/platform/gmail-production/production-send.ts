import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import { emailReconciliationRef } from "@/lib/platform/outbox/idempotency";
import { DEFAULT_ORG_ID, EMAIL_OUTBOX_REF_HEADER, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import {
  GMAIL_METADATA_SCOPE,
  reconcileGmailSentByOutboxRef,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import type { Business } from "@/lib/jobs-app/types";
import {
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  productionGmailCredentialsPresent,
  productionGmailSendReady,
  INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV,
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV,
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV,
} from "@/lib/platform/gmail-production/flags";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import {
  claimInvoiceFamilyBarrier,
  readInvoiceFamilyBarrier,
  releaseCleanFailedFamilyClaim,
  transitionInvoiceFamilyBarrier,
} from "@/lib/platform/gmail-production/family-barrier";
import { consumeInvoiceSendApproval, readInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  createPostgresDurableAttachmentStore,
  readVerifiedDualAttachments,
  type DurableAttachmentStore,
} from "@/lib/platform/gmail-production/attachment-store";
import { assertLiveSendGateOpen } from "@/lib/platform/gmail-production/send-gate";
import { bodySha256, type ProductionMimeAttachment } from "@/lib/platform/gmail-production/mime";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { sendProductionGmailMessage, type ProductionGmailSendResult } from "@/lib/platform/gmail-production/transport";
import type { ProductionFetch } from "@/lib/platform/gmail-production/oauth";

export type ProductionSendResult = {
  ok: boolean;
  sent: boolean;
  blocked: boolean;
  status: string;
  reason: string;
  deliveryState: "sent_confirmed" | "accepted_unverified" | "unknown" | "failed" | "disabled" | "blocked";
  providerMessageId: string;
  row: EmailOutboxRow | null;
};

export type ProductionSendTransport = {
  send(message: {
    from: string;
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    text: string;
    rfcMessageId: string;
    reconciliationRef: string;
    attachments: readonly ProductionMimeAttachment[];
  }): Promise<ProductionGmailSendResult>;
};

let liveGateTestHook: (() => Promise<void>) | null = null;

export function setProductionLiveGateTestHook(hook: (() => Promise<void>) | null): void {
  liveGateTestHook = hook;
}

function empty(reason: string, status: string, deliveryState: ProductionSendResult["deliveryState"] = "blocked"): ProductionSendResult {
  return {
    ok: false,
    sent: false,
    blocked: true,
    status,
    reason,
    deliveryState,
    providerMessageId: "",
    row: null,
  };
}

function productionIdempotencyKey(input: {
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string;
}): string {
  return ["oro", input.business, "gmail-prod", input.invoiceId, input.invoiceNumber, input.revisionKey ?? ""].join(":");
}

async function markOutbox(query: Query, id: string, claimToken: string, status: string, error: string, extra: Record<string, unknown>, now: Date, providerMessageId = ""): Promise<EmailOutboxRow | null> {
  const updated = await query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = $3,
            last_error = $4,
            payload = payload || $5::jsonb,
            provider_message_id = CASE WHEN $6 <> '' THEN $6 ELSE provider_message_id END,
            sent_at = CASE WHEN $3 = 'sent' THEN $7 ELSE sent_at END,
            updated_at = $7
      WHERE id = $1::uuid AND claim_token = $2
      RETURNING id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
                scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
                reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
                transport, revision_key, attempt_count, last_error, payload, created_at, updated_at`,
    [id, claimToken, status, error, JSON.stringify(extra), providerMessageId, now.toISOString()],
  );
  return updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(query, id);
}

export async function dispatchProductionGmailSend(input: {
  query: Query;
  approvalId: string;
  actorEmail: string;
  invoiceVersion: string;
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
  text: string;
  env?: Record<string, string | undefined>;
  now?: Date;
  store?: DurableAttachmentStore;
  transport?: ProductionSendTransport;
  fetchImpl?: ProductionFetch;
  metadataVerified?: boolean;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (!invoiceGmailProductionSendEnabled(env)) return empty("production_send_off", "disabled", "disabled");
  if (!productionGmailCredentialsPresent(env) && !input.transport) {
    return empty("credentials_absent", "disabled", "disabled");
  }
  if (!(await detectA9B2SchemaReady(input.query))) return empty("schema_067_required", "blocked");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required", "blocked");

  const approval = await readInvoiceSendApproval(input.query, input.approvalId);
  if (!approval) return empty("approval_missing", "blocked");
  const taxSha = sha256PdfBytes(input.taxInvoicePdf);
  const companionSha = sha256PdfBytes(input.companionPdf);
  const textHash = bodySha256(input.text);
  const consumed = await consumeInvoiceSendApproval({
    query: input.query,
    approvalId: input.approvalId,
    consumedBy: input.actorEmail,
    now,
    expected: {
      taxPdfSha256: taxSha,
      companionPdfSha256: companionSha,
      fromHeader: approval.fromHeader,
      toHeader: approval.toHeader,
      ccHeader: approval.ccHeader,
      bccHeader: approval.bccHeader,
      subject: approval.subject,
      bodySha256: textHash,
      invoiceVersion: input.invoiceVersion,
    },
  });
  if (!consumed.ok) return empty(consumed.reason, "blocked");

  const store = input.store ?? createPostgresDurableAttachmentStore(input.query);
  const storeKey = consumed.approval.id;
  try {
    await store.put({
      orgId: consumed.approval.orgId,
      business: consumed.approval.business,
      storeKey,
      kind: "tax_invoice",
      filename: `${consumed.approval.invoiceNumber}_Tax-Invoice.pdf`,
      contentType: "application/pdf",
      content: Buffer.from(input.taxInvoicePdf),
      byteSize: input.taxInvoicePdf.byteLength,
      sha256: taxSha,
    });
    await store.put({
      orgId: consumed.approval.orgId,
      business: consumed.approval.business,
      storeKey,
      kind: "companion",
      filename: `${consumed.approval.invoiceNumber}_Work-Summary.pdf`,
      contentType: "application/pdf",
      content: Buffer.from(input.companionPdf),
      byteSize: input.companionPdf.byteLength,
      sha256: companionSha,
    });
  } catch (error) {
    return empty(error instanceof Error ? error.message : "attachment_store_failed", "blocked");
  }

  const queued = await enqueueEmailOutbox(input.query, {
    business: consumed.approval.business as Business,
    channel: "tax_invoice",
    invoiceId: consumed.approval.invoiceId,
    idempotencyKey: productionIdempotencyKey({
      business: consumed.approval.business,
      invoiceId: consumed.approval.invoiceId,
      invoiceNumber: consumed.approval.invoiceNumber,
      revisionKey: consumed.approval.revisionKey,
    }),
    logicalSendKey: invoiceFamilyKey({
      orgId: consumed.approval.orgId,
      business: consumed.approval.business,
      invoiceId: consumed.approval.invoiceId,
      invoiceNumber: consumed.approval.invoiceNumber,
      revisionKey: consumed.approval.revisionKey,
    }),
    transport: "gmail_api_https",
    revisionKey: consumed.approval.revisionKey,
    immediate: true,
    payload: {
      productionGmail: true,
      approvalId: consumed.approval.id,
      from: consumed.approval.fromHeader,
      to: consumed.approval.toHeader,
      cc: consumed.approval.ccHeader,
      bcc: consumed.approval.bccHeader,
      subject: consumed.approval.subject,
      bodySha256: consumed.approval.bodySha256,
      taxInvoiceSha256: taxSha,
      companionSha256: companionSha,
      storeKey,
      invoiceNumber: consumed.approval.invoiceNumber,
    },
  }, now);
  if (!queued.row) return empty(queued.reason || "enqueue_failed", "blocked");

  const claimedFamily = await claimInvoiceFamilyBarrier({
    query: input.query,
    orgId: consumed.approval.orgId,
    business: consumed.approval.business,
    invoiceId: consumed.approval.invoiceId,
    invoiceNumber: consumed.approval.invoiceNumber,
    revisionKey: consumed.approval.revisionKey,
    path: "gmail_api_https",
    outboxId: queued.row.id,
    now,
  });
  if (!claimedFamily.ok) return empty(claimedFamily.reason, claimedFamily.row?.state ?? "blocked");

  const claimToken = crypto.randomUUID();
  const claimedOutbox = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = 'sending', claimed_at = $2, claim_token = $3, attempt_count = attempt_count + 1, updated_at = $2
      WHERE id = $1::uuid AND status = 'queued' AND claimed_at IS NULL
      RETURNING id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
                scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
                reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
                transport, revision_key, attempt_count, last_error, payload, created_at, updated_at`,
    [queued.row.id, now.toISOString(), claimToken],
  );
  const outbox = claimedOutbox[0] ? asEmailOutboxRow(claimedOutbox[0]) : null;
  if (!outbox) {
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
      state: "stranded",
      lastError: "outbox_claim_failed",
      now,
    });
    return empty("outbox_claim_failed", "stranded");
  }

  await transitionInvoiceFamilyBarrier({
    query: input.query,
    business: consumed.approval.business,
    familyKey: claimedFamily.row.familyKey,
    claimToken: claimedFamily.row.claimToken,
    state: "in_flight",
    outboxId: outbox.id,
    now,
  });

  const verified = await readVerifiedDualAttachments({
    store,
    business: consumed.approval.business,
    storeKey,
    taxSha256: taxSha,
    companionSha256: companionSha,
  });
  if (!verified.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", verified.reason, { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
    });
    return empty(verified.reason, "failed", "failed");
  }

  if (liveGateTestHook) await liveGateTestHook();
  const liveApproval = await readInvoiceSendApproval(input.query, consumed.approval.id);
  if (!liveApproval || liveApproval.revokedAt) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", "approval_revoked", { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
    });
    return empty("approval_revoked", "failed", "failed");
  }
  const gate = await assertLiveSendGateOpen({
    query: input.query,
    business: consumed.approval.business,
  });
  if (!gate.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", gate.reason, { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
    });
    return empty(gate.reason, "failed", "failed");
  }

  const rfcMessageId = `<prod-${outbox.id}@orosvc.com>`;
  const attachments: ProductionMimeAttachment[] = [
    {
      filename: verified.tax.filename,
      contentType: "application/pdf",
      content: verified.tax.content,
      sha256: verified.tax.sha256,
      byteSize: verified.tax.byteSize,
    },
    {
      filename: verified.companion.filename,
      contentType: "application/pdf",
      content: verified.companion.content,
      sha256: verified.companion.sha256,
      byteSize: verified.companion.byteSize,
    },
  ];
  const transport = input.transport ?? {
    send: (message) => sendProductionGmailMessage({ message, env, fetchImpl: input.fetchImpl }),
  };

  let delivered: ProductionGmailSendResult;
  try {
    delivered = await transport.send({
      from: consumed.approval.fromHeader,
      to: consumed.approval.toHeader,
      cc: consumed.approval.ccHeader,
      bcc: consumed.approval.bccHeader,
      subject: consumed.approval.subject,
      text: input.text,
      rfcMessageId,
      reconciliationRef: outbox.reconciliationRef || emailReconciliationRef(outbox.id),
      attachments,
    });
  } catch {
    delivered = { ok: false, timeout: true, error: "gmail_send_network" };
  }

  if (!delivered.ok) {
    const unknown = delivered.timeout || !delivered.preAcceptRejected;
    const status = unknown ? "unknown" : "failed";
    await markOutbox(input.query, outbox.id, claimToken, status, delivered.error, {
      deliveryState: unknown ? "unknown" : "failed",
      transport: "gmail_api_https",
    }, now);
    if (unknown) {
      await transitionInvoiceFamilyBarrier({
        query: input.query,
        business: consumed.approval.business,
        familyKey: claimedFamily.row.familyKey,
        claimToken: claimedFamily.row.claimToken,
        state: "unknown",
        lastError: delivered.error,
        now,
      });
      return { ...empty("unknown", "unknown", "unknown"), row: await readEmailOutbox(input.query, outbox.id) };
    }
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
    });
    return { ...empty(delivered.error, "failed", "failed"), row: await readEmailOutbox(input.query, outbox.id) };
  }

  const verifiedMatch = input.metadataVerified === true;
  const nextStatus = verifiedMatch ? "sent" : "unknown";
  const deliveryState = verifiedMatch ? "sent_confirmed" : "accepted_unverified";
  try {
    const stored = await markOutbox(input.query, outbox.id, claimToken, nextStatus, verifiedMatch ? "" : "accepted_but_unverified", {
      deliveryState,
      platformSendAccepted: true,
      inboxDeliveryProven: verifiedMatch,
      confirmedSent: verifiedMatch,
    }, now, delivered.providerMessageId);
    if (!stored || (verifiedMatch && stored.status !== "sent") || (!verifiedMatch && stored.status !== "unknown")) {
      throw new Error("post_send_commit_failed");
    }
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
      state: verifiedMatch ? "sent" : "accepted_unverified",
      now,
    });
    return {
      ok: verifiedMatch,
      sent: verifiedMatch,
      blocked: !verifiedMatch,
      status: stored.status,
      reason: verifiedMatch ? "" : "accepted_but_unverified",
      deliveryState,
      providerMessageId: delivered.providerMessageId,
      row: stored,
    };
  } catch {
    try {
      await markOutbox(input.query, outbox.id, claimToken, "unknown", "post_send_commit_failed", {
        deliveryState: "unknown",
        platformSendAccepted: true,
      }, now, delivered.providerMessageId);
    } catch {
      // Leave stranded. Never requeue.
    }
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: consumed.approval.business,
      familyKey: claimedFamily.row.familyKey,
      claimToken: claimedFamily.row.claimToken,
      state: "post_send_db_failed",
      lastError: "post_send_commit_failed",
      now,
    }).catch(() => null);
    return {
      ok: false,
      sent: false,
      blocked: true,
      status: "unknown",
      reason: "post_send_commit_failed",
      deliveryState: "unknown",
      providerMessageId: delivered.providerMessageId,
      row: await readEmailOutbox(input.query, outbox.id),
    };
  }
}

export async function recoverUnknownProductionSend(input: {
  query: Query;
  outboxId: string;
  gmail: GmailReconcileClient;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (!invoiceGmailProductionReconcileEnabled(env)) return empty("production_reconcile_off", "disabled", "disabled");
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (current.status !== "unknown") return empty("not_unknown", current.status);
  const modeRaw = (env[INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV] ?? "").trim();
  const mode = modeRaw === "gmail_readonly_query" ? "gmail_readonly_query" : modeRaw === "gmail_metadata_bounded" ? "gmail_metadata_bounded" : null;
  const scope = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? GMAIL_METADATA_SCOPE).trim();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  if (!mode || !mailbox) return { ...empty("manual_reconcile_required", "unknown", "unknown"), row: current };
  const scanned = await reconcileGmailSentByOutboxRef({
    client: input.gmail,
    mode,
    scope,
    target: {
      reconciliationRef: current.reconciliationRef,
      from: String(current.payload.from ?? productionSendAs(current.business).header),
      to: String(current.payload.to ?? ""),
      subject: String(current.payload.subject ?? ""),
      claimedAt: current.claimedAt ?? current.updatedAt,
      mailbox,
    },
  });
  if (!scanned.ok) return { ...empty("manual_reconcile_required", "unknown", "unknown"), row: current };
  const familyKey = current.logicalSendKey;
  const barrier = await readInvoiceFamilyBarrier({
    query: input.query,
    business: current.business,
    invoiceId: current.invoiceId ?? "",
    invoiceNumber: String(current.payload.invoiceNumber ?? ""),
    revisionKey: current.revisionKey,
  });
  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = 'sent', sent_at = $2, last_error = '',
            provider_message_id = $3, delivered_rfc_message_id = $4,
            payload = payload || $5::jsonb, updated_at = $2
      WHERE id = $1::uuid AND status = 'unknown' AND reconciliation_ref = $6
      RETURNING id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
                scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
                reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
                transport, revision_key, attempt_count, last_error, payload, created_at, updated_at`,
    [
      current.id,
      now.toISOString(),
      scanned.providerMessageId,
      scanned.deliveredRfcMessageId,
      JSON.stringify({ deliveryState: "sent_confirmed", confirmedSent: true, recoveredReadOnly: true }),
      current.reconciliationRef,
    ],
  );
  if (!updated[0]) return { ...empty("manual_reconcile_required", "unknown", "unknown"), row: current };
  if (barrier) {
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: current.business,
      familyKey: barrier.familyKey || familyKey,
      claimToken: barrier.claimToken,
      state: "sent",
      now,
    });
  }
  return {
    ok: true,
    sent: true,
    blocked: false,
    status: "sent",
    reason: "",
    deliveryState: "sent_confirmed",
    providerMessageId: scanned.providerMessageId,
    row: asEmailOutboxRow(updated[0]),
  };
}

export { EMAIL_OUTBOX_REF_HEADER, DEFAULT_ORG_ID, productionGmailSendReady };
