import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import { emailReconciliationRef } from "@/lib/platform/outbox/idempotency";
import { DEFAULT_ORG_ID, EMAIL_OUTBOX_REF_HEADER, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import {
  GMAIL_METADATA_SCOPE,
  reconcileGmailSentByOutboxRef,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import type { Business } from "@/lib/jobs-app/types";
import {
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionStage2ProbeEnabled,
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
import { consumeInvoiceSendApproval, readInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  createPostgresDurableAttachmentStore,
  readVerifiedDualAttachments,
  type DurableAttachmentStore,
} from "@/lib/platform/gmail-production/attachment-store";
import { assertLiveSendGateOpen } from "@/lib/platform/gmail-production/send-gate";
import { bodySha256, buildProductionMime, type ProductionMimeAttachment } from "@/lib/platform/gmail-production/mime";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { sendProductionGmailMessage, verifyProductionGmailProfile, type ProductionGmailSendResult } from "@/lib/platform/gmail-production/transport";
import { refreshProductionGmailAccessToken, type ProductionFetch } from "@/lib/platform/gmail-production/oauth";
import { invoiceHasBlockingSendHistory } from "@/lib/platform/gmail-production/source-record";

export type ProductionSendResult = {
  ok: boolean;
  sent: boolean;
  blocked: boolean;
  status: string;
  reason: string;
  deliveryState: "sent_confirmed" | "accepted_unverified" | "unknown" | "failed" | "disabled" | "blocked" | "queued";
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
  prepare?: () => Promise<{ ok: true } | { ok: false; reason: string }>;
};

let liveGateTestHook: (() => Promise<void>) | null = null;
let tokenRefreshTestHook: (() => Promise<void>) | null = null;

export function setProductionLiveGateTestHook(hook: (() => Promise<void>) | null): void {
  liveGateTestHook = hook;
}

export function setProductionTokenRefreshTestHook(hook: (() => Promise<void>) | null): void {
  tokenRefreshTestHook = hook;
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

const OUTBOX_RETURNING = `
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
  transport, revision_key, attempt_count, last_error, payload, created_at, updated_at
`.trim();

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
      RETURNING ${OUTBOX_RETURNING}`,
    [id, claimToken, status, error, JSON.stringify(extra), providerMessageId, now.toISOString()],
  );
  return updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(query, id);
}

async function assertApprovalLive(query: Query, approvalId: string, now: Date): Promise<{ ok: true } | { ok: false; reason: string }> {
  const approval = await readInvoiceSendApproval(query, approvalId);
  if (!approval) return { ok: false, reason: "approval_missing" };
  if (approval.revokedAt) return { ok: false, reason: "approval_revoked" };
  if (Date.parse(approval.expiresAt) <= now.getTime()) return { ok: false, reason: "approval_expired" };
  return { ok: true };
}

export async function enqueueProductionGmailSend(input: {
  query: Query;
  approvalId: string;
  actorEmail: string;
  jobId: string;
  env?: Record<string, string | undefined>;
  now?: Date;
  store?: DurableAttachmentStore;
  taxInvoicePdf?: unknown;
  companionPdf?: unknown;
  text?: unknown;
  scheduledSendAt?: unknown;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (input.taxInvoicePdf !== undefined || input.companionPdf !== undefined || input.text !== undefined || input.scheduledSendAt !== undefined) {
    return empty("client_payload_rejected", "blocked");
  }
  if (!invoiceGmailProductionSendEnabled(env)) return empty("production_send_off", "disabled", "disabled");
  if (!(await detectA9B2SchemaReady(input.query))) return empty("schema_067_required", "blocked");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required", "blocked");
  const approval = await readInvoiceSendApproval(input.query, input.approvalId);
  if (!approval) return empty("approval_missing", "blocked");
  if (approval.authorizedBy !== input.actorEmail.trim().toLowerCase() && approval.authorizedBy !== input.actorEmail.trim().toLowerCase()) {
    // owner actor must match authorized_by
  }
  if (approval.authorizedBy !== input.actorEmail.trim().toLowerCase()) return empty("approval_owner_mismatch", "blocked");
  const history = await invoiceHasBlockingSendHistory({
    query: input.query,
    jobId: input.jobId,
    invoiceId: approval.invoiceId,
    invoiceNumber: approval.invoiceNumber,
  });
  if (history.blocked) return empty(history.reason, "blocked");
  if (approval.notionId) {
    const guard = await assertInvoiceSendAllowed(input.query, {
      notionId: approval.notionId,
      business: approval.business as Business,
      invoiceNumber: approval.invoiceNumber,
      lifecycleVersion: Number(approval.invoiceVersion) || undefined,
    });
    if (!guard.ok) return empty(guard.reason, "blocked");
  }
  const store = input.store ?? createPostgresDurableAttachmentStore(input.query);
  const source = await readVerifiedDualAttachments({
    store,
    business: approval.business,
    storeKey: `source:${approval.invoiceId}`,
    taxSha256: approval.taxPdfSha256,
    companionSha256: approval.companionPdfSha256,
  });
  if (!source.ok) return empty(source.reason, "blocked");
  if (bodySha256(approval.bodyText) !== approval.bodySha256) return empty("body_hash_mismatch", "blocked");

  try {
    const queued = await runQueryTransaction(input.query, async (tx) => {
      const txStore = input.store ?? createPostgresDurableAttachmentStore(tx);
      const consumed = await consumeInvoiceSendApproval({
        query: tx,
        approvalId: approval.id,
        consumedBy: input.actorEmail,
        now,
        expected: {
          taxPdfSha256: approval.taxPdfSha256,
          companionPdfSha256: approval.companionPdfSha256,
          fromHeader: approval.fromHeader,
          toHeader: approval.toHeader,
          ccHeader: approval.ccHeader,
          bccHeader: approval.bccHeader,
          subject: approval.subject,
          bodySha256: approval.bodySha256,
          invoiceVersion: approval.invoiceVersion,
        },
      });
      if (!consumed.ok) throw new Error(consumed.reason);
      await txStore.put({
        orgId: approval.orgId,
        business: approval.business,
        storeKey: approval.id,
        kind: "tax_invoice",
        filename: source.tax.filename,
        contentType: "application/pdf",
        content: source.tax.content,
        byteSize: source.tax.byteSize,
        sha256: source.tax.sha256,
      });
      await txStore.put({
        orgId: approval.orgId,
        business: approval.business,
        storeKey: approval.id,
        kind: "companion",
        filename: source.companion.filename,
        contentType: "application/pdf",
        content: source.companion.content,
        byteSize: source.companion.byteSize,
        sha256: source.companion.sha256,
      });
      const inserted = await enqueueEmailOutbox(tx, {
        business: approval.business as Business,
        channel: "tax_invoice",
        invoiceId: approval.invoiceId,
        jobId: input.jobId,
        idempotencyKey: productionIdempotencyKey({
          business: approval.business,
          invoiceId: approval.invoiceId,
          invoiceNumber: approval.invoiceNumber,
          revisionKey: approval.revisionKey,
        }),
        logicalSendKey: invoiceFamilyKey({
          orgId: approval.orgId,
          business: approval.business,
          invoiceId: approval.invoiceId,
          invoiceNumber: approval.invoiceNumber,
          revisionKey: approval.revisionKey,
          rootInvoiceId: approval.rootInvoiceId,
        }),
        transport: "gmail_api_https",
        revisionKey: approval.revisionKey,
        payload: {
          productionGmail: true,
          approvalId: approval.id,
          from: approval.fromHeader,
          to: approval.toHeader,
          cc: approval.ccHeader,
          bcc: approval.bccHeader,
          subject: approval.subject,
          text: approval.bodyText,
          bodySha256: approval.bodySha256,
          taxInvoiceSha256: approval.taxPdfSha256,
          companionSha256: approval.companionPdfSha256,
          storeKey: approval.id,
          invoiceNumber: approval.invoiceNumber,
          sendMode: approval.sendMode,
          notionId: approval.notionId,
          rootInvoiceId: approval.rootInvoiceId,
        },
      }, now);
      if (!inserted.row) throw new Error(inserted.reason || "enqueue_failed");
      const claimed = await claimInvoiceFamilyBarrier({
        query: tx,
        orgId: approval.orgId,
        business: approval.business,
        invoiceId: approval.invoiceId,
        invoiceNumber: approval.invoiceNumber,
        revisionKey: approval.revisionKey,
        rootInvoiceId: approval.rootInvoiceId,
        path: "gmail_api_https",
        outboxId: inserted.row.id,
        now,
      });
      if (!claimed.ok) throw new Error(claimed.reason);
      return inserted.row;
    });
    return {
      ok: true,
      sent: false,
      blocked: false,
      status: "queued",
      reason: "",
      deliveryState: "queued",
      providerMessageId: "",
      row: queued,
    };
  } catch (error) {
    return empty(error instanceof Error ? error.message : "enqueue_failed", "blocked");
  }
}

export async function cancelProductionGmailSend(input: {
  query: Query;
  outboxId: string;
  actorEmail: string;
  business: string;
  invoiceId: string;
  now?: Date;
}): Promise<ProductionSendResult> {
  const now = input.now ?? new Date();
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (current.business !== input.business || current.invoiceId !== input.invoiceId) {
    return empty("ownership_mismatch", current.status);
  }
  if (current.status !== "queued" || current.claimedAt) return empty("cancel_conflict", current.status);
  if (Date.parse(current.scheduledSendAt) <= now.getTime()) return empty("undo_window_closed", current.status);
  const approvalId = String(current.payload.approvalId ?? "");
  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = 'canceled', canceled_at = $2, updated_at = $2
      WHERE id = $1::uuid AND status = 'queued' AND claimed_at IS NULL
      RETURNING ${OUTBOX_RETURNING}`,
    [current.id, now.toISOString()],
  );
  if (!updated[0]) return empty("cancel_conflict", current.status);
  if (approvalId) await revokeInvoiceSendApproval({ query: input.query, approvalId, now });
  const barrier = await readInvoiceFamilyBarrier({
    query: input.query,
    business: current.business,
    invoiceId: current.invoiceId ?? "",
    invoiceNumber: String(current.payload.invoiceNumber ?? ""),
    revisionKey: current.revisionKey,
    rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
  });
  if (barrier && !barrier.claimToken) {
    // keep
  }
  if (barrier) {
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: current.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
    });
  }
  return {
    ok: true,
    sent: false,
    blocked: false,
    status: "canceled",
    reason: "",
    deliveryState: "blocked",
    providerMessageId: "",
    row: asEmailOutboxRow(updated[0]),
  };
}

export async function dispatchProductionGmailSend(input: {
  query: Query;
  outboxId?: string;
  approvalId?: string;
  actorEmail: string;
  env?: Record<string, string | undefined>;
  now?: Date;
  store?: DurableAttachmentStore;
  transport?: ProductionSendTransport;
  fetchImpl?: ProductionFetch;
  taxInvoicePdf?: unknown;
  companionPdf?: unknown;
  text?: unknown;
  scheduledSendAt?: unknown;
  metadataVerified?: unknown;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (input.taxInvoicePdf !== undefined || input.companionPdf !== undefined || input.text !== undefined || input.scheduledSendAt !== undefined) {
    return empty("client_payload_rejected", "blocked");
  }
  if (input.metadataVerified !== undefined) return empty("metadata_shortcut_rejected", "blocked");
  if (!invoiceGmailProductionSendEnabled(env)) return empty("production_send_off", "disabled", "disabled");
  if (!productionGmailCredentialsPresent(env) && !input.transport) {
    return empty("credentials_absent", "disabled", "disabled");
  }
  if (!(await detectA9B2SchemaReady(input.query))) return empty("schema_067_required", "blocked");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required", "blocked");

  let current = input.outboxId ? await readEmailOutbox(input.query, input.outboxId) : null;
  if (!current && input.approvalId) {
    const rows = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
      `SELECT ${OUTBOX_RETURNING} FROM platform.email_outbox WHERE payload->>'approvalId' = $1 LIMIT 1`,
      [input.approvalId],
    );
    current = rows[0] ? asEmailOutboxRow(rows[0]) : null;
  }
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (current.status === "canceled" || current.canceledAt) return empty("canceled", "canceled");
  if (current.status !== "queued") return empty("not_queued", current.status);
  if (Date.parse(current.scheduledSendAt) > now.getTime()) return empty("undo_window_open", "queued", "queued");

  const approvalId = String(current.payload.approvalId ?? "");
  const live = await assertApprovalLive(input.query, approvalId, now);
  if (!live.ok) return empty(live.reason, "blocked");
  const approval = await readInvoiceSendApproval(input.query, approvalId);
  if (!approval) return empty("approval_missing", "blocked");
  if (approval.notionId) {
    const guard = await assertInvoiceSendAllowed(input.query, {
      notionId: approval.notionId,
      business: approval.business as Business,
      invoiceNumber: approval.invoiceNumber,
      lifecycleVersion: Number(approval.invoiceVersion) || undefined,
    });
    if (!guard.ok) return empty(guard.reason, "blocked");
  }

  const claimToken = crypto.randomUUID();
  const claimedOutbox = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = 'sending', claimed_at = $2, claim_token = $3, attempt_count = attempt_count + 1, updated_at = $2
      WHERE id = $1::uuid AND status = 'queued' AND claimed_at IS NULL AND canceled_at IS NULL
        AND scheduled_send_at <= $2
      RETURNING ${OUTBOX_RETURNING}`,
    [current.id, now.toISOString(), claimToken],
  );
  const outbox = claimedOutbox[0] ? asEmailOutboxRow(claimedOutbox[0]) : null;
  if (!outbox) return empty("claim_conflict", current.status);

  const barrier = await readInvoiceFamilyBarrier({
    query: input.query,
    business: outbox.business,
    invoiceId: outbox.invoiceId ?? "",
    invoiceNumber: String(outbox.payload.invoiceNumber ?? ""),
    revisionKey: outbox.revisionKey,
    rootInvoiceId: String(outbox.payload.rootInvoiceId ?? ""),
  });
  if (!barrier) return empty("family_barrier_missing", "stranded");
  await transitionInvoiceFamilyBarrier({
    query: input.query,
    business: outbox.business,
    familyKey: barrier.familyKey,
    claimToken: barrier.claimToken,
    state: "in_flight",
    outboxId: outbox.id,
    now,
  });

  const store = input.store ?? createPostgresDurableAttachmentStore(input.query);
  const verified = await readVerifiedDualAttachments({
    store,
    business: outbox.business,
    storeKey: String(outbox.payload.storeKey ?? approval.id),
    taxSha256: approval.taxPdfSha256,
    companionSha256: approval.companionPdfSha256,
  });
  if (!verified.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", verified.reason, { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
    });
    return empty(verified.reason, "failed", "failed");
  }

  const text = approval.bodyText || String(outbox.payload.text ?? "");
  const attachments: ProductionMimeAttachment[] = [
    { filename: verified.tax.filename, contentType: "application/pdf", content: verified.tax.content, sha256: verified.tax.sha256, byteSize: verified.tax.byteSize },
    { filename: verified.companion.filename, contentType: "application/pdf", content: verified.companion.content, sha256: verified.companion.sha256, byteSize: verified.companion.byteSize },
  ];
  const rfcMessageId = `<prod-${outbox.id}@orosvc.com>`;
  const mime = buildProductionMime({
    from: approval.fromHeader,
    to: approval.toHeader,
    cc: approval.ccHeader,
    bcc: approval.bccHeader,
    subject: approval.subject,
    text,
    rfcMessageId,
    reconciliationRef: outbox.reconciliationRef || emailReconciliationRef(outbox.id),
    attachments,
  });
  if (!mime.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", mime.reason, { deliveryState: "failed" }, now);
    return empty(mime.reason, "failed", "failed");
  }

  if (tokenRefreshTestHook) await tokenRefreshTestHook();
  if (!input.transport) {
    const refreshed = await refreshProductionGmailAccessToken({ env, fetchImpl: input.fetchImpl, now });
    if (!refreshed.ok) {
      await markOutbox(input.query, outbox.id, claimToken, "failed", refreshed.reason, { deliveryState: "failed" }, now);
      return empty(refreshed.reason, "failed", "failed");
    }
    const profile = await verifyProductionGmailProfile({ env, fetchImpl: input.fetchImpl, accessToken: refreshed.accessToken });
    if (!profile.ok) {
      await markOutbox(input.query, outbox.id, claimToken, "failed", profile.reason, { deliveryState: "failed" }, now);
      return empty(profile.reason, "failed", "failed");
    }
  } else if (input.transport.prepare) {
    const prepared = await input.transport.prepare();
    if (!prepared.ok) {
      await markOutbox(input.query, outbox.id, claimToken, "failed", prepared.reason, { deliveryState: "failed" }, now);
      return empty(prepared.reason, "failed", "failed");
    }
  }

  if (liveGateTestHook) await liveGateTestHook();
  const recheck = await assertApprovalLive(input.query, approval.id, new Date());
  if (!recheck.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", recheck.reason, { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
    });
    return empty(recheck.reason, "failed", "failed");
  }
  const gate = await assertLiveSendGateOpen({ query: input.query, business: outbox.business });
  if (!gate.ok) {
    await markOutbox(input.query, outbox.id, claimToken, "failed", gate.reason, { deliveryState: "failed" }, now);
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
    });
    return empty(gate.reason, "failed", "failed");
  }
  const latest = await readEmailOutbox(input.query, outbox.id);
  if (!latest || latest.status !== "sending" || latest.canceledAt) {
    return empty("canceled", latest?.status ?? "canceled");
  }

  await input.query(
    `UPDATE platform.invoice_send_family_barrier SET http_post_started_at = $4, updated_at = $4
      WHERE org_id = $1 AND business = $2 AND family_key = $3`,
    [outbox.orgId, outbox.business, barrier.familyKey, now.toISOString()],
  );

  const transport = input.transport ?? {
    send: (message) => sendProductionGmailMessage({
      message,
      env,
      fetchImpl: input.fetchImpl,
    }),
  };

  let delivered: ProductionGmailSendResult;
  try {
    delivered = await transport.send({
      from: approval.fromHeader,
      to: approval.toHeader,
      cc: approval.ccHeader,
      bcc: approval.bccHeader,
      subject: approval.subject,
      text,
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
        business: outbox.business,
        familyKey: barrier.familyKey,
        claimToken: barrier.claimToken,
        state: "unknown",
        lastError: delivered.error,
        now,
      });
      return { ...empty("unknown", "unknown", "unknown"), row: await readEmailOutbox(input.query, outbox.id) };
    }
    await releaseCleanFailedFamilyClaim({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
    });
    return { ...empty(delivered.error, "failed", "failed"), row: await readEmailOutbox(input.query, outbox.id) };
  }

  try {
    const stored = await markOutbox(input.query, outbox.id, claimToken, "unknown", "accepted_but_unverified", {
      deliveryState: "accepted_unverified",
      platformSendAccepted: true,
      inboxDeliveryProven: false,
      confirmedSent: false,
    }, now, delivered.providerMessageId);
    if (!stored || stored.status !== "unknown") throw new Error("post_send_commit_failed");
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
      state: "accepted_unverified",
      now,
    });
    return {
      ok: false,
      sent: false,
      blocked: true,
      status: stored.status,
      reason: "accepted_but_unverified",
      deliveryState: "accepted_unverified",
      providerMessageId: delivered.providerMessageId,
      row: stored,
    };
  } catch {
    try {
      await markOutbox(input.query, outbox.id, claimToken, "unknown", "post_send_commit_failed", {
        deliveryState: "unknown",
        platformSendAccepted: true,
        inboxDeliveryProven: false,
      }, now, delivered.providerMessageId);
    } catch {
      // Leave stranded.
    }
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: outbox.business,
      familyKey: barrier.familyKey,
      claimToken: barrier.claimToken,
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

function recoverableStatus(status: string, barrierState?: string): boolean {
  return status === "unknown" || status === "sending" || barrierState === "stranded" || barrierState === "post_send_db_failed" || barrierState === "accepted_unverified";
}

export async function recoverUnknownProductionSend(input: {
  query: Query;
  outboxId: string;
  gmail: GmailReconcileClient;
  actorEmail?: string;
  business?: string;
  invoiceId?: string;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (!invoiceGmailProductionReconcileEnabled(env)) return empty("production_reconcile_off", "disabled", "disabled");
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (input.business && current.business !== input.business) return empty("ownership_mismatch", current.status);
  if (input.invoiceId && current.invoiceId !== input.invoiceId) return empty("ownership_mismatch", current.status);
  const barrier = await readInvoiceFamilyBarrier({
    query: input.query,
    business: current.business,
    invoiceId: current.invoiceId ?? "",
    invoiceNumber: String(current.payload.invoiceNumber ?? ""),
    revisionKey: current.revisionKey,
    rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
  });
  if (!recoverableStatus(current.status, barrier?.state)) return empty("not_recoverable", current.status);
  const modeRaw = (env[INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV] ?? "").trim();
  const mode = modeRaw === "gmail_readonly_query" ? "gmail_readonly_query" : modeRaw === "gmail_metadata_bounded" ? "gmail_metadata_bounded" : null;
  const scope = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? GMAIL_METADATA_SCOPE).trim();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  if (!mode || !mailbox) return { ...empty("manual_reconcile_required", current.status, "unknown"), row: current };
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
  if (!scanned.ok) return { ...empty("manual_reconcile_required", current.status, "unknown"), row: current };
  if (!scanned.deliveredRfcMessageId.trim()) return { ...empty("rfc_message_id_required", current.status, "unknown"), row: current };
  if (current.providerMessageId && current.providerMessageId !== scanned.providerMessageId) {
    return { ...empty("provider_message_id_mismatch", current.status, "unknown"), row: current };
  }
  try {
    const stored = await runQueryTransaction(input.query, async (tx) => {
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `UPDATE platform.email_outbox
            SET status = 'sent', sent_at = $2, last_error = '',
                provider_message_id = $3, delivered_rfc_message_id = $4,
                payload = payload || $5::jsonb, updated_at = $2
          WHERE id = $1::uuid AND status IN ('unknown', 'sending') AND reconciliation_ref = $6
          RETURNING ${OUTBOX_RETURNING}`,
        [
          current.id,
          now.toISOString(),
          scanned.providerMessageId,
          scanned.deliveredRfcMessageId,
          JSON.stringify({
            deliveryState: "sent_confirmed",
            confirmedSent: true,
            recoveredReadOnly: true,
            inboxDeliveryProven: false,
            sentMailboxRetained: true,
          }),
          current.reconciliationRef,
        ],
      );
      if (!updated[0]) throw new Error("reconcile_cas_failed");
      if (barrier) {
        const moved = await transitionInvoiceFamilyBarrier({
          query: tx,
          business: current.business,
          familyKey: barrier.familyKey,
          claimToken: barrier.claimToken,
          state: "sent",
          now,
        });
        if (!moved) throw new Error("barrier_update_failed");
      }
      return asEmailOutboxRow(updated[0]);
    });
    return {
      ok: true,
      sent: true,
      blocked: false,
      status: "sent",
      reason: "",
      deliveryState: "sent_confirmed",
      providerMessageId: scanned.providerMessageId,
      row: stored,
    };
  } catch {
    return { ...empty("manual_reconcile_required", current.status, "unknown"), row: current };
  }
}

export async function probeProductionGmailReadiness(input: {
  query: Query;
  gmail?: GmailReconcileClient;
  probeMessageId?: string;
  env?: Record<string, string | undefined>;
}): Promise<{
  ok: boolean;
  writes: number;
  flags: Record<string, boolean>;
  schema068: boolean;
  profile?: string;
  reason: string;
}> {
  const env = input.env ?? process.env;
  const flags = {
    send: invoiceGmailProductionSendEnabled(env),
    reconcile: invoiceGmailProductionReconcileEnabled(env),
    stage2: invoiceGmailProductionStage2ProbeEnabled(env),
  };
  const schema068 = await detectStage1SchemaReady(input.query);
  if (!invoiceGmailProductionStage2ProbeEnabled(env)) {
    return { ok: false, writes: 0, flags, schema068, reason: "stage2_probe_off" };
  }
  if (!input.gmail) return { ok: false, writes: 0, flags, schema068, reason: "gmail_client_required" };
  const profile = await input.gmail.getProfile();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  if ((profile.emailAddress ?? "").trim().toLowerCase() !== mailbox) {
    return { ok: false, writes: 0, flags, schema068, profile: profile.emailAddress ?? "", reason: "mailbox_identity_mismatch" };
  }
  if (input.probeMessageId) {
    await input.gmail.getMessage({
      userId: "me",
      id: input.probeMessageId,
      format: "metadata",
      metadataHeaders: ["X-ORO-Outbox-Ref", "Message-ID", "From", "To", "Subject"],
    });
  }
  return { ok: true, writes: 0, flags, schema068, profile: profile.emailAddress ?? "", reason: "" };
}

export { EMAIL_OUTBOX_REF_HEADER, DEFAULT_ORG_ID, productionGmailSendReady, UNDO_SEND_WINDOW_MS };
