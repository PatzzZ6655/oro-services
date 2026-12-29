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
  listAllSentIds,
  readGmailSentBaseline,
  GMAIL_SENT_BASELINE_PAYLOAD_KEY,
  type GmailReconcileClient,
  type GmailSentBaseline,
} from "@/lib/platform/outbox/gmail-reconcile";
import { PRODUCTION_GMAIL_BASELINE_BUDGET_MS, PRODUCTION_GMAIL_RECONCILE_BUDGET_MS } from "@/lib/platform/gmail-production/reconcile-client";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import { assertSyntheticInvoiceSendAllowed } from "@/lib/platform/gmail-production/synthetic-guard";
import { isStage1IsolatedSyntheticRecord, isUnifiedSyntheticRecord, isControlledSyntheticNumber, isStage2cdSessionSyntheticNumber } from "@/lib/platform/invoices/synthetic-isolation";
import { resolveControlledSyntheticFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { readDbClock } from "@/lib/platform/gmail-production/send-window";
import {
  acquireStage2AdvisoryLock,
  lockControlledSessionRow,
  lockLegacyGatesInBusinessOrder,
  lockSessionGatesInBusinessOrder,
} from "@/lib/platform/gmail-production/lock-order";
import { parseSessionDeadline } from "@/lib/platform/gmail-production/send-gate";
import {
  assertSessionSendGateOpen,
  closeSessionSendGate,
  readSessionIdForInvoice,
} from "@/lib/platform/gmail-production/session-gate";
import {
  assertApprovalWindowOpen,
  assertStage2SyntheticAuthorizationBudget,
  lockBackExpiredSendGate,
} from "@/lib/platform/gmail-production/send-window";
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
  releaseBoundGmailFamilyClaim,
  transitionInvoiceFamilyBarrier,
} from "@/lib/platform/gmail-production/family-barrier";
import { consumeInvoiceSendApproval, readInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  createPostgresDurableAttachmentStore,
  readVerifiedDualAttachments,
  type DurableAttachmentStore,
} from "@/lib/platform/gmail-production/attachment-store";
import { closeBothBrandsOnFatalSend } from "@/lib/platform/gmail-production/watchdog";
import { bodySha256, buildProductionMime, type ProductionMimeAttachment } from "@/lib/platform/gmail-production/mime";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import {
  postPreparedProductionGmailSend,
  prepareProductionGmailSend,
  type ProductionGmailSendResult,
} from "@/lib/platform/gmail-production/transport";
import { type ProductionFetch } from "@/lib/platform/gmail-production/oauth";
import { invoiceHasBlockingSendHistory } from "@/lib/platform/gmail-production/source-record";
import { STAGE2_PASSED_PROBES, stage2RfcMessageIdsAreDistinct, verifyStage2ProbeMetadata } from "@/lib/platform/gmail-production/stage2-probes";
import {
  invoiceGmailProductionCustomerSendEnabled,
  invoiceGmailProductionSyntheticProbeEnabled,
  isPatPrivateTestInbox,
} from "@/lib/platform/gmail-production/flags";

export type ProductionSendResult = {
  ok: boolean;
  sent: boolean;
  blocked: boolean;
  status: string;
  reason: string;
  deliveryState: "sent_confirmed" | "accepted_unverified" | "unknown" | "failed" | "disabled" | "blocked" | "queued";
  providerMessageId: string;
  row: EmailOutboxRow | null;
  alertRequired?: boolean;
  backupCloseOnlyRequired?: boolean;
  fatalLockbackFailed?: boolean;
  baselineEvidence?: {
    baselineIdCount: number;
    captureDurationMs: number | null;
    newIdCount: number | null;
    reconcileDurationMs: number | null;
  };
};

export type ProductionBeforePost = () => Promise<{ ok: true } | { ok: false; reason: string }>;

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
  }, ctx: { beforePost: ProductionBeforePost }): Promise<ProductionGmailSendResult>;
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

async function lockbackAfterFatalSend(query: Query, updatedBy: string): Promise<{ alertRequired: boolean; backupCloseOnlyRequired: boolean; fatalLockbackFailed: boolean }> {
  try {
    const closed = await closeBothBrandsOnFatalSend({ query, updatedBy });
    if (!closed.ok) {
      return { alertRequired: true, backupCloseOnlyRequired: true, fatalLockbackFailed: true };
    }
    return { alertRequired: false, backupCloseOnlyRequired: false, fatalLockbackFailed: false };
  } catch {
    return { alertRequired: true, backupCloseOnlyRequired: true, fatalLockbackFailed: true };
  }
}

function productionIdempotencyKey(input: {
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string;
  approvalId?: string;
}): string {
  return ["oro", input.business, "gmail-prod", input.invoiceId, input.invoiceNumber, input.revisionKey ?? "", input.approvalId ?? ""].join(":");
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

async function markOutboxStrict(input: {
  query: Query;
  id: string;
  orgId: string;
  business: string;
  claimToken: string;
  status: string;
  error: string;
  extra: Record<string, unknown>;
  now: Date;
}): Promise<EmailOutboxRow> {
  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
    `UPDATE platform.email_outbox
        SET status = $5,
            last_error = $6,
            payload = payload || $7::jsonb,
            updated_at = $8
      WHERE id = $1::uuid AND claim_token = $2 AND org_id = $3 AND business = $4
        AND status = 'sending'
      RETURNING ${OUTBOX_RETURNING}`,
    [input.id, input.claimToken, input.orgId, input.business, input.status, input.error, JSON.stringify(input.extra), input.now.toISOString()],
  );
  if (updated.length !== 1 || !updated[0]) throw new Error("outbox_cas_failed");
  return asEmailOutboxRow(updated[0]);
}

async function assertApprovalLive(query: Query, approvalId: string, now: Date): Promise<{ ok: true } | { ok: false; reason: string }> {
  const approval = await readInvoiceSendApproval(query, approvalId);
  if (!approval) return { ok: false, reason: "approval_missing" };
  if (approval.revokedAt) return { ok: false, reason: "approval_revoked" };
  const window = await assertApprovalWindowOpen({ query, expiresAt: approval.expiresAt, now });
  if (!window.ok) {
    if (window.reason === "approval_expired" || window.reason === "remaining_window_insufficient") {
      await lockBackExpiredSendGate({
        query,
        orgId: approval.orgId,
        business: approval.business,
        updatedBy: "stage2-auto-lock-back",
      }).catch(() => undefined);
    }
    return window;
  }
  return { ok: true };
}

async function assertApprovalSendGuard(input: {
  query: Query;
  approval: { sendMode: string; notionId: string; business: string; invoiceNumber: string; invoiceId: string; invoiceVersion: string };
  jobId: string;
  allowStage1MockSynthetic?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!input.approval.notionId) return { ok: true };
  if (input.approval.sendMode === "synthetic_probe") {
    const docs = await input.query<{ is_test: unknown; job_id: string; number: string | null; revision: number | string | null }>(
      `SELECT is_test, job_id, number, revision FROM platform.billing_docs WHERE id = $1::uuid`,
      [input.approval.invoiceId],
    );
    const invoices = await input.query<{ inactive: unknown; notion_id: string; business: string }>(
      `SELECT inactive, notion_id, business FROM platform.invoices WHERE invoice_number = $1`,
      [input.approval.invoiceNumber],
    );
    if (docs.length !== 1 || invoices.length !== 1) return { ok: false, reason: "synthetic_record_required" };
    if ((docs[0]!.number ?? "").trim() !== input.approval.invoiceNumber) return { ok: false, reason: "invoice_mismatch" };
    if (input.jobId && docs[0]!.job_id !== input.jobId) return { ok: false, reason: "job_mismatch" };
    const pinned = isUnifiedSyntheticRecord({
      isTest: docs[0]!.is_test,
      inactive: invoices[0]!.inactive,
      invoiceNumber: input.approval.invoiceNumber,
      jobId: docs[0]!.job_id,
      notionId: invoices[0]!.notion_id,
      business: invoices[0]!.business,
      orgId: "oro",
    });
    const stage1Mock = input.allowStage1MockSynthetic === true && isStage1IsolatedSyntheticRecord({
      isTest: docs[0]!.is_test,
      inactive: invoices[0]!.inactive,
      invoiceNumber: input.approval.invoiceNumber,
    });
    if (!pinned && !stage1Mock) {
      return { ok: false, reason: "synthetic_record_required" };
    }
    const synthetic = await assertSyntheticInvoiceSendAllowed(input.query, {
      notionId: input.approval.notionId,
      business: input.approval.business as Business,
      invoiceNumber: input.approval.invoiceNumber,
      invoiceId: input.approval.invoiceId,
      jobId: input.jobId || docs[0]!.job_id,
      isTest: docs[0]!.is_test,
      inactive: invoices[0]!.inactive,
      allowStage1MockSynthetic: input.allowStage1MockSynthetic === true,
    });
    if (!synthetic.ok) return synthetic;
    if (String(synthetic.lifecycleVersion) !== String(input.approval.invoiceVersion)) {
      return { ok: false, reason: "version_mismatch" };
    }
    if (String(Number(docs[0]!.revision) || 1) !== String(input.approval.invoiceVersion)) {
      return { ok: false, reason: "version_mismatch" };
    }
    const published = await input.query<{ live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string }>(
      `SELECT live_version, tax_pdf_sha256, companion_pdf_sha256 FROM platform.invoice_published_pdf WHERE invoice_id = $1`,
      [input.approval.invoiceId],
    );
    if (published.length !== 1) return { ok: false, reason: "authoritative_pdf_missing" };
    if (published[0]!.live_version !== String(input.approval.invoiceVersion)) return { ok: false, reason: "version_mismatch" };
    const attachments = await input.query<{ kind: string; sha256: string }>(
      `SELECT kind, sha256 FROM platform.invoice_send_attachment WHERE store_key = $1`,
      [`source:${input.approval.invoiceId}`],
    );
    const tax = attachments.find((row) => row.kind === "tax_invoice");
    const companion = attachments.find((row) => row.kind === "companion");
    if (!tax || !companion) return { ok: false, reason: "attachment_missing" };
    if (published[0]!.tax_pdf_sha256 !== tax.sha256 || published[0]!.companion_pdf_sha256 !== companion.sha256) {
      return { ok: false, reason: "published_hash_mismatch" };
    }
    return { ok: true };
  }
  const guard = await assertInvoiceSendAllowed(input.query, {
    notionId: input.approval.notionId,
    business: input.approval.business as Business,
    invoiceNumber: input.approval.invoiceNumber,
    lifecycleVersion: Number(input.approval.invoiceVersion) || undefined,
  });
  if (!guard.ok) return guard;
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
  allowStage1MockSynthetic?: boolean;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  if (input.taxInvoicePdf !== undefined || input.companionPdf !== undefined || input.text !== undefined || input.scheduledSendAt !== undefined) {
    return empty("client_payload_rejected", "blocked");
  }
  if (!invoiceGmailProductionSendEnabled(env)) return empty("production_send_off", "disabled", "disabled");
  if (!(await detectA9B2SchemaReady(input.query))) return empty("schema_067_required", "blocked");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required", "blocked");
  const now = input.now ?? await readDbClock(input.query);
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
  const live = await assertApprovalLive(input.query, approval.id, now);
  if (!live.ok) return empty(live.reason, "blocked");
  const guarded = await assertApprovalSendGuard({
    query: input.query,
    approval,
    jobId: input.jobId,
    allowStage1MockSynthetic: input.allowStage1MockSynthetic === true,
  });
  if (!guarded.ok) return empty(guarded.reason, "blocked");
  const fixtures = isControlledSyntheticNumber(approval.invoiceNumber)
    ? await resolveControlledSyntheticFixtures({ query: input.query, invoiceNumber: approval.invoiceNumber })
    : [];
  const pinned = fixtures.find((fixture) => fixture.invoiceNumber === approval.invoiceNumber);
  const budget = await assertStage2SyntheticAuthorizationBudget({
    query: input.query,
    invoiceNumber: approval.invoiceNumber,
    taxPdfSha256: approval.taxPdfSha256,
    companionPdfSha256: approval.companionPdfSha256,
    expectedTaxSha256: pinned?.taxSha256,
    expectedCompanionSha256: pinned?.companionSha256,
    phase: "enqueue",
    allowStage1MockSynthetic: input.allowStage1MockSynthetic === true,
  });
  if (!budget.ok) return empty(budget.reason, "blocked");
  if (isStage2cdSessionSyntheticNumber(approval.invoiceNumber)) {
    const { readSessionIdForInvoice } = await import("@/lib/platform/gmail-production/session-gate");
    const { assertSessionSendAdmission } = await import("@/lib/platform/gmail-production/admission");
    const sessionId = await readSessionIdForInvoice(input.query, approval.invoiceNumber);
    if (!sessionId) return empty("session_missing", "blocked");
    const { assertEmporoOnlyBrandAllowed } = await import("@/lib/platform/gmail-production/emporo-only");
    const brandAllowed = await assertEmporoOnlyBrandAllowed({ query: input.query, sessionId, business: approval.business });
    if (!brandAllowed.ok) return empty(brandAllowed.reason, "blocked");
    const admission = await assertSessionSendAdmission({ query: input.query, sessionId, env });
    if (!admission.ok) return empty(admission.reason, "blocked");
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
          approvalId: approval.id,
        }),
        logicalSendKey: `${invoiceFamilyKey({
          orgId: approval.orgId,
          business: approval.business,
          invoiceId: approval.invoiceId,
          invoiceNumber: approval.invoiceNumber,
          revisionKey: approval.revisionKey,
          rootInvoiceId: approval.rootInvoiceId,
        })}:approval:${approval.id}`,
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
          sessionId: isStage2cdSessionSyntheticNumber(approval.invoiceNumber)
            ? (await readSessionIdForInvoice(tx, approval.invoiceNumber)) ?? ""
            : "",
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
  const now = input.now ?? await readDbClock(input.query);
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (current.business !== input.business || current.invoiceId !== input.invoiceId) {
    return empty("ownership_mismatch", current.status);
  }
  if (current.status !== "queued" || current.claimedAt) return empty("cancel_conflict", current.status);
  if (Date.parse(current.scheduledSendAt) <= now.getTime()) return empty("undo_window_closed", current.status);
  const approvalId = String(current.payload.approvalId ?? "");
  try {
    const canceled = await runQueryTransaction(input.query, async (tx) => {
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `UPDATE platform.email_outbox
            SET status = 'canceled', canceled_at = $4, updated_at = $4
          WHERE id = $1::uuid AND org_id = $2 AND business = $3
            AND status = 'queued' AND claimed_at IS NULL AND canceled_at IS NULL
          RETURNING ${OUTBOX_RETURNING}`,
        [current.id, current.orgId, current.business, now.toISOString()],
      );
      if (updated.length !== 1 || !updated[0]) throw new Error("cancel_conflict");
      const barrier = await readInvoiceFamilyBarrier({
        query: tx,
        orgId: current.orgId,
        business: current.business,
        invoiceId: current.invoiceId ?? "",
        invoiceNumber: String(current.payload.invoiceNumber ?? ""),
        revisionKey: current.revisionKey,
        rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
      });
      if (!barrier) throw new Error("family_barrier_missing");
      const released = await releaseBoundGmailFamilyClaim({
        query: tx,
        orgId: current.orgId,
        business: current.business,
        familyKey: barrier.familyKey,
        claimToken: barrier.claimToken,
        outboxId: current.id,
        states: ["claimed"],
      });
      if (!released) throw new Error("family_release_failed");
      if (approvalId) await revokeInvoiceSendApproval({ query: tx, approvalId, now });
      return asEmailOutboxRow(updated[0]);
    });
    return {
      ok: true,
      sent: false,
      blocked: false,
      status: "canceled",
      reason: "",
      deliveryState: "blocked",
      providerMessageId: "",
      row: canceled,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "cancel_conflict";
    return empty(reason, current.status);
  }
}

function bindingMismatch(input: {
  orgId?: string;
  business?: string;
  invoiceId?: string;
  rootInvoiceId?: string;
  actorEmail: string;
  approval: { orgId: string; business: string; invoiceId: string; rootInvoiceId: string; authorizedBy: string; consumedBy: string | null };
  outbox: EmailOutboxRow;
}): string | null {
  if (input.orgId && input.approval.orgId !== input.orgId) return "ownership_mismatch";
  if (input.business && (input.approval.business !== input.business || input.outbox.business !== input.business)) return "ownership_mismatch";
  if (input.invoiceId && (input.approval.invoiceId !== input.invoiceId || input.outbox.invoiceId !== input.invoiceId)) return "ownership_mismatch";
  if (input.rootInvoiceId && input.approval.rootInvoiceId && input.approval.rootInvoiceId !== input.rootInvoiceId) return "ownership_mismatch";
  const actor = input.actorEmail.trim().toLowerCase();
  if (input.approval.authorizedBy !== actor) return "approval_owner_mismatch";
  if (input.approval.consumedBy && input.approval.consumedBy !== actor) return "approval_owner_mismatch";
  return null;
}

export async function atomicBeforePost(input: {
  query: Query;
  orgId: string;
  outboxId: string;
  claimToken: string;
  approvalId: string;
  business: string;
  familyKey: string;
  barrierClaimToken: string;
  env: Record<string, string | undefined>;
  now: Date;
  mime?: { from: string; to: string; cc?: string; bcc?: string };
  allowStage1MockSynthetic?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      const approvalInvoice = await tx<{ invoice_number: string }>(
        `SELECT invoice_number FROM platform.invoice_send_approval WHERE id = $1::uuid`,
        [input.approvalId],
      );
      const sessionScoped = isStage2cdSessionSyntheticNumber(approvalInvoice[0]?.invoice_number);
      const sessionId = sessionScoped ? await readSessionIdForInvoice(tx, approvalInvoice[0]!.invoice_number) : null;
      if (sessionId) await lockControlledSessionRow(tx, sessionId);
      await lockLegacyGatesInBusinessOrder(tx, input.orgId);
      if (sessionId) await lockSessionGatesInBusinessOrder(tx, sessionId);
      const gate = sessionScoped
        ? (sessionId
          ? await tx<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
            `SELECT send_enabled, revoked, updated_by FROM platform.invoice_gmail_session_gate
              WHERE session_id = $1::uuid AND org_id = $2 AND business = $3 FOR UPDATE`,
            [sessionId, input.orgId, input.business],
          )
          : [])
        : await tx<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
          `SELECT send_enabled, revoked, updated_by FROM platform.invoice_gmail_send_gate WHERE org_id = $1 AND business = $2 FOR UPDATE`,
          [input.orgId, input.business],
        );
      const approval = await tx<{
        org_id: string; business: string; revoked_at: string | Date | null; expires_at: string | Date; send_mode: string;
        from_header: string; to_header: string; cc_header: string; bcc_header: string; invoice_id: string; invoice_number: string;
        invoice_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string; notion_id: string;
      }>(
        `SELECT org_id, business, revoked_at, expires_at, send_mode, from_header, to_header, cc_header, bcc_header,
                invoice_id, invoice_number, invoice_version, tax_pdf_sha256, companion_pdf_sha256, notion_id
           FROM platform.invoice_send_approval WHERE id = $1::uuid FOR UPDATE`,
        [input.approvalId],
      );
      const lockBack = async () => {
        if (sessionScoped && sessionId) {
          const closed = await closeSessionSendGate({
            query: tx,
            sessionId,
            orgId: input.orgId,
            business: input.business,
            updatedBy: "stage2-auto-lock-back",
          });
          if (!closed.ok) throw new Error(closed.reason);
          return;
        }
        await tx(
          `UPDATE platform.invoice_gmail_send_gate
              SET send_enabled = false, revoked = true, updated_at = clock_timestamp(), updated_by = $3
            WHERE org_id = $1 AND business = $2`,
          [input.orgId, input.business, "stage2-auto-lock-back"],
        );
      };
      if (gate.length !== 1 || !gate[0] || gate[0].revoked || !gate[0].send_enabled) {
        return { ok: false as const, reason: gate[0]?.revoked ? "send_gate_revoked" : "send_gate_disabled" };
      }
      if (sessionScoped && sessionId) {
        const { assertSessionSendAdmission } = await import("@/lib/platform/gmail-production/admission");
        const admission = await assertSessionSendAdmission({
          query: tx,
          sessionId,
          env: input.env,
          requireSendAuthorization: true,
        });
        if (!admission.ok) return { ok: false as const, reason: admission.reason };
      }
      if (!approval[0]) return { ok: false as const, reason: "approval_missing" };
      if (approval[0].org_id !== input.orgId || approval[0].business !== input.business) {
        return { ok: false as const, reason: "ownership_mismatch" };
      }
      if (approval[0].revoked_at) return { ok: false as const, reason: "approval_revoked" };
      const mode = approval[0].send_mode === "customer" ? "customer" : "synthetic_probe";
      if (mode === "synthetic_probe") {
        if (!invoiceGmailProductionSyntheticProbeEnabled(input.env)) return { ok: false as const, reason: "synthetic_probe_off" };
        if (!isPatPrivateTestInbox(approval[0].to_header)) return { ok: false as const, reason: "synthetic_recipient_required" };
        if ((approval[0].cc_header ?? "").trim() || (approval[0].bcc_header ?? "").trim()) {
          return { ok: false as const, reason: "synthetic_cc_bcc_rejected" };
        }
        const mime = input.mime;
        if (!mime
          || mime.from !== approval[0].from_header
          || mime.to !== approval[0].to_header
          || (mime.cc ?? "") !== (approval[0].cc_header ?? "")
          || (mime.bcc ?? "") !== (approval[0].bcc_header ?? "")) {
          return { ok: false as const, reason: "mime_header_mismatch" };
        }
        const docs = await tx<{ is_test: unknown; job_id: string; number: string | null; revision: number | string | null }>(
          `SELECT is_test, job_id, number, revision FROM platform.billing_docs WHERE id = $1::uuid FOR UPDATE`,
          [approval[0].invoice_id],
        );
        const invoices = await tx<{ inactive: unknown; notion_id: string; business: string }>(
          `SELECT inactive, notion_id, business FROM platform.invoices WHERE invoice_number = $1 FOR UPDATE`,
          [approval[0].invoice_number],
        );
        const reviews = await tx<{ lifecycle_version: number | string }>(
          `SELECT lifecycle_version FROM platform.invoice_lifecycle_review WHERE notion_id = $1 FOR UPDATE`,
          [approval[0].notion_id],
        );
        const published = await tx<{ live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string }>(
          `SELECT live_version, tax_pdf_sha256, companion_pdf_sha256 FROM platform.invoice_published_pdf WHERE invoice_id = $1 FOR UPDATE`,
          [approval[0].invoice_id],
        );
        if (docs.length !== 1 || invoices.length !== 1 || reviews.length !== 1 || published.length !== 1) {
          return { ok: false as const, reason: "pre_post_cas_mismatch" };
        }
        const pinned = isUnifiedSyntheticRecord({
          isTest: docs[0]!.is_test,
          inactive: invoices[0]!.inactive,
          invoiceNumber: approval[0].invoice_number,
          jobId: docs[0]!.job_id,
          notionId: invoices[0]!.notion_id,
          business: invoices[0]!.business,
          orgId: approval[0].org_id,
        });
        const stage1Mock = input.allowStage1MockSynthetic === true && isStage1IsolatedSyntheticRecord({
          isTest: docs[0]!.is_test,
          inactive: invoices[0]!.inactive,
          invoiceNumber: approval[0].invoice_number,
        });
        if (!pinned && !stage1Mock) return { ok: false as const, reason: "synthetic_record_required" };
        if (pinned) {
          const fixtures = await resolveControlledSyntheticFixtures({
            query: tx,
            invoiceNumber: approval[0]!.invoice_number,
          });
          const fixture = fixtures.find((item) => item.invoiceNumber === approval[0]!.invoice_number);
          if (!fixture || fixture.taxSha256 !== approval[0].tax_pdf_sha256 || fixture.companionSha256 !== approval[0].companion_pdf_sha256) {
            return { ok: false as const, reason: "fixture_hash_mismatch" };
          }
          const budgetNumbers = isStage2cdSessionSyntheticNumber(approval[0]!.invoice_number)
            ? (await tx<{ invoice_number: string }>(
              `SELECT invoice_number FROM platform.invoice_gmail_session_fixture
                WHERE session_id = (SELECT session_id FROM platform.invoice_gmail_session_fixture WHERE invoice_number = $1)`,
              [approval[0]!.invoice_number],
            )).map((row) => row.invoice_number)
            : ["TEST_INV_S901", "TEST_INV_S902"];
          const budgetCount = await tx<{ n: string | number }>(
            `SELECT count(*)::int AS n FROM platform.invoice_send_approval
              WHERE send_mode = 'synthetic_probe' AND invoice_number = ANY($1::text[])`,
            [budgetNumbers],
          );
          if (Number(budgetCount[0]?.n ?? 0) > 2) return { ok: false as const, reason: "synthetic_authorization_limit" };
        }
        if (String(Number(docs[0]!.revision) || 1) !== approval[0].invoice_version) return { ok: false as const, reason: "version_mismatch" };
        if (String(reviews[0]!.lifecycle_version) !== approval[0].invoice_version) return { ok: false as const, reason: "version_mismatch" };
        if (published[0]!.live_version !== approval[0].invoice_version) return { ok: false as const, reason: "version_mismatch" };
        if (published[0]!.tax_pdf_sha256 !== approval[0].tax_pdf_sha256 || published[0]!.companion_pdf_sha256 !== approval[0].companion_pdf_sha256) {
          return { ok: false as const, reason: "published_hash_mismatch" };
        }
        const attachments = await tx<{ kind: string; sha256: string }>(
          `SELECT kind, sha256 FROM platform.invoice_send_attachment
            WHERE org_id = $1 AND business = $2 AND store_key = $3
            FOR UPDATE`,
          [input.orgId, input.business, input.approvalId],
        );
        const tax = attachments.find((row) => row.kind === "tax_invoice");
        const companion = attachments.find((row) => row.kind === "companion");
        if (!tax || tax.sha256 !== approval[0].tax_pdf_sha256 || !companion || companion.sha256 !== approval[0].companion_pdf_sha256) {
          return { ok: false as const, reason: "attachment_hash_mismatch" };
        }
      } else if (!invoiceGmailProductionCustomerSendEnabled(input.env)) {
        return { ok: false as const, reason: "customer_send_off" };
      }
      const outbox = await tx<{ org_id: string; business: string; status: string; canceled_at: string | Date | null; claim_token: string | null }>(
        `SELECT org_id, business, status, canceled_at, claim_token FROM platform.email_outbox WHERE id = $1::uuid FOR UPDATE`,
        [input.outboxId],
      );
      if (!outbox[0] || outbox[0].org_id !== input.orgId || outbox[0].business !== input.business) {
        return { ok: false as const, reason: "ownership_mismatch" };
      }
      if (outbox[0].status !== "sending" || outbox[0].canceled_at || outbox[0].claim_token !== input.claimToken) {
        return { ok: false as const, reason: "canceled" };
      }
      const barrier = await tx<{ org_id: string; business: string; outbox_id: string | null; claim_token: string; state: string; http_post_started_at: string | Date | null }>(
        `SELECT org_id, business, outbox_id::text AS outbox_id, claim_token, state, http_post_started_at
           FROM platform.invoice_send_family_barrier
          WHERE org_id = $1 AND business = $2 AND family_key = $3
          FOR UPDATE`,
        [input.orgId, input.business, input.familyKey],
      );
      if (!barrier[0] || barrier[0].claim_token !== input.barrierClaimToken || barrier[0].outbox_id !== input.outboxId) {
        return { ok: false as const, reason: "family_barrier_mismatch" };
      }
      if (barrier[0].state !== "in_flight" && barrier[0].state !== "claimed") {
        return { ok: false as const, reason: "family_barrier_mismatch" };
      }
      const clock = await tx<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
      const dbNow = clock[0]?.now instanceof Date ? clock[0].now : new Date(String(clock[0]?.now ?? ""));
      if (!Number.isFinite(dbNow.getTime())) return { ok: false as const, reason: "db_clock_unavailable" };
      const sessionDeadline = parseSessionDeadline(gate[0].updated_by);
      if (!sessionDeadline || sessionDeadline.getTime() <= dbNow.getTime() || sessionDeadline.getTime() - dbNow.getTime() < 90_000) {
        await lockBack();
        return { ok: false as const, reason: "session_deadline_expired" };
      }
      const remaining = new Date(approval[0].expires_at).getTime() - dbNow.getTime();
      if (remaining <= 0 || remaining < 90_000) {
        await lockBack();
        return { ok: false as const, reason: remaining <= 0 ? "approval_expired" : "remaining_window_insufficient" };
      }
      const stamped = await tx<{ family_key: string }>(
        `UPDATE platform.invoice_send_family_barrier
            SET http_post_started_at = $6, updated_at = $6
          WHERE org_id = $1 AND business = $2 AND family_key = $3
            AND outbox_id = $4::uuid AND claim_token = $5
            AND http_post_started_at IS NULL
          RETURNING family_key`,
        [input.orgId, input.business, input.familyKey, input.outboxId, input.barrierClaimToken, input.now.toISOString()],
      );
      if (!stamped[0]) return { ok: false as const, reason: "post_already_started" };
      return { ok: true as const };
    });
  } catch {
    return { ok: false, reason: "before_post_failed" };
  }
}

export async function failCleanPrePost(input: {
  query: Query;
  outbox: EmailOutboxRow;
  claimToken: string;
  barrier: { familyKey: string; claimToken: string };
  reason: string;
  now: Date;
}): Promise<void> {
  await runQueryTransaction(input.query, async (tx) => {
    await markOutboxStrict({
      query: tx,
      id: input.outbox.id,
      orgId: input.outbox.orgId,
      business: input.outbox.business,
      claimToken: input.claimToken,
      status: "failed",
      error: input.reason,
      extra: { deliveryState: "failed", prePostCleanFailure: true },
      now: input.now,
    });
    const released = await releaseBoundGmailFamilyClaim({
      query: tx,
      orgId: input.outbox.orgId,
      business: input.outbox.business,
      familyKey: input.barrier.familyKey,
      claimToken: input.barrier.claimToken,
      outboxId: input.outbox.id,
      states: ["in_flight", "claimed"],
    });
    if (!released) throw new Error("family_release_failed");
  });
}

export async function dispatchProductionGmailSend(input: {
  query: Query;
  outboxId?: string;
  approvalId?: string;
  actorEmail: string;
  orgId?: string;
  business?: string;
  invoiceId?: string;
  rootInvoiceId?: string;
  jobId?: string;
  env?: Record<string, string | undefined>;
  now?: Date;
  store?: DurableAttachmentStore;
  transport?: ProductionSendTransport;
  gmail?: GmailReconcileClient;
  fetchImpl?: ProductionFetch;
  taxInvoicePdf?: unknown;
  companionPdf?: unknown;
  text?: unknown;
  scheduledSendAt?: unknown;
  metadataVerified?: unknown;
  allowStage1MockSynthetic?: boolean;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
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
  const now = input.now ?? await readDbClock(input.query);

  let current = input.outboxId ? await readEmailOutbox(input.query, input.outboxId) : null;
  if (!current && input.approvalId) {
    const rows = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(
      `SELECT ${OUTBOX_RETURNING} FROM platform.email_outbox WHERE payload->>'approvalId' = $1`,
      [input.approvalId],
    );
    if (rows.length > 1) return empty("ambiguous_outbox_lookup", "blocked");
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
  const mismatch = bindingMismatch({
    orgId: input.orgId,
    business: input.business,
    invoiceId: input.invoiceId,
    rootInvoiceId: input.rootInvoiceId,
    actorEmail: input.actorEmail,
    approval,
    outbox: current,
  });
  if (mismatch) return empty(mismatch, "blocked");
  if (input.jobId) {
    const history = await invoiceHasBlockingSendHistory({
      query: input.query,
      jobId: input.jobId,
      invoiceId: approval.invoiceId,
      invoiceNumber: approval.invoiceNumber,
    });
    if (history.blocked) return empty(history.reason, "blocked");
  }
  if (!input.transport && !isControlledSyntheticNumber(approval.invoiceNumber)) {
    return empty("synthetic_fixture_not_pinned", "blocked");
  }
  if (isStage2cdSessionSyntheticNumber(approval.invoiceNumber)) {
    const sessionId = await readSessionIdForInvoice(input.query, approval.invoiceNumber);
    if (!sessionId) return empty("session_missing", "blocked");
    const { assertEmporoOnlyBrandAllowed, assertReadableSessionMode, strictReconcileGuard } = await import("@/lib/platform/gmail-production/emporo-only");
    const brandAllowed = await assertEmporoOnlyBrandAllowed({ query: input.query, sessionId, business: approval.business });
    if (!brandAllowed.ok) return empty(brandAllowed.reason, "blocked");
    const sessionMode = await assertReadableSessionMode(input.query, sessionId);
    if (!sessionMode.ok) return empty(sessionMode.reason, "blocked");
    if (sessionMode.mode === "emporo_only" && !strictReconcileGuard(env).ok) {
      return empty("strict_reconcile_guard_failed", "blocked");
    }
    const sessionGate = await assertSessionSendGateOpen({
      query: input.query,
      sessionId,
      orgId: approval.orgId,
      business: approval.business,
    });
    if (!sessionGate.ok) return empty(sessionGate.reason, "blocked");
  }
  const guarded = await assertApprovalSendGuard({
    query: input.query,
    approval,
    jobId: input.jobId ?? "",
    allowStage1MockSynthetic: input.allowStage1MockSynthetic === true && Boolean(input.transport),
  });
  if (!guarded.ok) return empty(guarded.reason, "blocked");

  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  const modeRaw = (env[INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV] ?? "").trim();
  const mode = modeRaw === "gmail_readonly_query" ? "gmail_readonly_query" : "gmail_metadata_bounded";
  const scope = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? GMAIL_METADATA_SCOPE).trim();
  const ledger = await input.query<{ n: number; attempt_no: number | null }>(
    `SELECT count(*)::int AS n, min(attempt_no)::int AS attempt_no
       FROM platform.invoice_gmail_send_attempt_ledger
      WHERE outbox_id = $1::uuid`,
    [current.id],
  ).catch(() => []);
  if (!ledger[0]) return empty("baseline_ledger_unavailable", "blocked");
  if (Number(ledger[0].n) > 1) return empty("baseline_attempt_invalid", "blocked");
  if (current.claimedAt) return empty("baseline_row_already_claimed", "blocked");
  const baselineDeadlineMs = Date.now() + PRODUCTION_GMAIL_BASELINE_BUDGET_MS;
  const captureStarted = Date.now();
  let ids: string[] = [];
  if (input.gmail || (!input.transport && !input.allowStage1MockSynthetic)) {
    const client = input.gmail ?? (await import("@/lib/platform/gmail-production/reconcile-client")).createProductionGmailReconcileClient({
      env,
      fetchImpl: input.fetchImpl,
      deadlineMs: baselineDeadlineMs,
      budgetMs: PRODUCTION_GMAIL_BASELINE_BUDGET_MS,
    });
    if (!mailbox) return empty("baseline_mailbox_required", "blocked");
    try {
      const profile = await client.getProfile();
      if ((profile.emailAddress ?? "").trim().toLowerCase() !== mailbox) return empty("mailbox_identity_mismatch", "blocked");
      const listed = await listAllSentIds({
        client,
        mode,
        scope,
        claimedAt: now.toISOString(),
        deadlineMs: baselineDeadlineMs,
      });
      if (!listed.ok) return empty(listed.detail === "gmail_rate_limited" ? "gmail_rate_limited" : "baseline_capture_failed", "blocked");
      ids = listed.ids;
    } catch (error) {
      const text = error instanceof Error ? error.message : "baseline_capture_failed";
      return empty(/gmail_rate_limited/i.test(text) ? "gmail_rate_limited" : "baseline_capture_failed", "blocked");
    }
  }
  const postCaptureNow = input.now ?? await readDbClock(input.query);
  if (Date.parse(current.scheduledSendAt) > postCaptureNow.getTime()) return empty("undo_window_open", "queued", "queued");
  const liveAfterCapture = await assertApprovalLive(input.query, approvalId, postCaptureNow);
  if (!liveAfterCapture.ok) return empty(liveAfterCapture.reason, "blocked");
  const baseline: GmailSentBaseline = {
    outboxId: current.id,
    reconciliationRef: current.reconciliationRef,
    mailbox: mailbox || "mock-transport",
    capturedAt: postCaptureNow.toISOString(),
    ids,
    idCount: ids.length,
    captureDurationMs: Date.now() - captureStarted,
  };

  const claimToken = crypto.randomUUID();
  let outbox: EmailOutboxRow | null = null;
  try {
    outbox = await runQueryTransaction(input.query, async (tx) => {
      const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `SELECT ${OUTBOX_RETURNING} FROM platform.email_outbox WHERE id = $1::uuid FOR UPDATE`,
        [current.id],
      );
      const row = locked[0] ? asEmailOutboxRow(locked[0]) : null;
      if (!row) throw new Error("missing");
      const lockedApproval = await readInvoiceSendApproval(tx, String(row.payload.approvalId ?? ""));
      if (!lockedApproval) throw new Error("approval_missing");
      const lockedMismatch = bindingMismatch({
        orgId: input.orgId,
        business: input.business,
        invoiceId: input.invoiceId,
        rootInvoiceId: input.rootInvoiceId,
        actorEmail: input.actorEmail,
        approval: lockedApproval,
        outbox: row,
      });
      if (lockedMismatch) throw new Error(lockedMismatch);
      const claimedOutbox = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `UPDATE platform.email_outbox
            SET status = 'sending', claimed_at = $2, claim_token = $3, attempt_count = attempt_count + 1,
                payload = payload || $4::jsonb, updated_at = $2
          WHERE id = $1::uuid AND status = 'queued' AND claimed_at IS NULL AND canceled_at IS NULL
            AND scheduled_send_at <= $2
          RETURNING ${OUTBOX_RETURNING}`,
        [row.id, postCaptureNow.toISOString(), claimToken, JSON.stringify({ [GMAIL_SENT_BASELINE_PAYLOAD_KEY]: baseline })],
      );
      if (!claimedOutbox[0]) throw new Error("claim_conflict");
      return asEmailOutboxRow(claimedOutbox[0]);
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "claim_conflict";
    return empty(reason, reason === "ownership_mismatch" || reason === "approval_owner_mismatch" ? "blocked" : current.status);
  }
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
    try {
      await failCleanPrePost({ query: input.query, outbox, claimToken, barrier, reason: verified.reason, now });
    } catch {
      return empty("pre_post_cas_failed", "sending", "blocked");
    }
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
    try {
      await failCleanPrePost({ query: input.query, outbox, claimToken, barrier, reason: mime.reason, now });
    } catch {
      return empty("pre_post_cas_failed", "sending", "blocked");
    }
    return empty(mime.reason, "failed", "failed");
  }

  if (tokenRefreshTestHook) await tokenRefreshTestHook();
  const outbound = {
    from: approval.fromHeader,
    to: approval.toHeader,
    cc: approval.ccHeader,
    bcc: approval.bccHeader,
    subject: approval.subject,
    text,
    rfcMessageId,
    reconciliationRef: outbox.reconciliationRef || emailReconciliationRef(outbox.id),
    attachments,
  };
  let preparedRaw = "";
  let preparedToken = "";
  if (!input.transport) {
    const prepared = await prepareProductionGmailSend({ message: outbound, env, fetchImpl: input.fetchImpl });
    if (!prepared.ok) {
      try {
        await failCleanPrePost({ query: input.query, outbox, claimToken, barrier, reason: prepared.reason, now });
      } catch {
        return empty("pre_post_cas_failed", "sending", "blocked");
      }
      return empty(prepared.reason, "failed", "failed");
    }
    preparedRaw = prepared.prepared.raw;
    preparedToken = prepared.prepared.accessToken;
  } else if (input.transport.prepare) {
    const prepared = await input.transport.prepare();
    if (!prepared.ok) {
      try {
        await failCleanPrePost({ query: input.query, outbox, claimToken, barrier, reason: prepared.reason, now });
      } catch {
        return empty("pre_post_cas_failed", "sending", "blocked");
      }
      return empty(prepared.reason, "failed", "failed");
    }
  }

  if (liveGateTestHook) await liveGateTestHook();
  const beforePost: ProductionBeforePost = () => atomicBeforePost({
    query: input.query,
    orgId: outbox.orgId,
    outboxId: outbox.id,
    claimToken,
    approvalId: approval.id,
    business: outbox.business,
    familyKey: barrier.familyKey,
    barrierClaimToken: barrier.claimToken,
    env,
    now: new Date(),
    mime: { from: outbound.from, to: outbound.to, cc: outbound.cc, bcc: outbound.bcc },
    allowStage1MockSynthetic: input.allowStage1MockSynthetic === true && Boolean(input.transport),
  });

  let delivered: ProductionGmailSendResult;
  try {
    if (input.transport) {
      delivered = await input.transport.send(outbound, { beforePost });
    } else {
      delivered = await postPreparedProductionGmailSend({
        prepared: { raw: preparedRaw, accessToken: preparedToken },
        beforePost,
        env,
        fetchImpl: input.fetchImpl,
      });
    }
  } catch {
    delivered = { ok: false, timeout: true, error: "gmail_send_network" };
  }

  if (!delivered.ok) {
    const unknown = delivered.timeout || !delivered.preAcceptRejected;
    if (unknown) {
      await markOutbox(input.query, outbox.id, claimToken, "unknown", delivered.error, {
        deliveryState: "unknown",
        transport: "gmail_api_https",
      }, now);
      await transitionInvoiceFamilyBarrier({
        query: input.query,
        orgId: outbox.orgId,
        business: outbox.business,
        familyKey: barrier.familyKey,
        claimToken: barrier.claimToken,
        state: "unknown",
        lastError: delivered.error,
        now,
      });
      const lockback = await lockbackAfterFatalSend(input.query, "stage2-unknown-lockback");
      return { ...empty("unknown", "unknown", "unknown"), ...lockback, row: await readEmailOutbox(input.query, outbox.id) };
    }
    const started = await input.query<{ http_post_started_at: string | Date | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier
        WHERE org_id = $1 AND business = $2 AND family_key = $3`,
      [outbox.orgId, outbox.business, barrier.familyKey],
    );
    if (started[0]?.http_post_started_at) {
      await transitionInvoiceFamilyBarrier({
        query: input.query,
        orgId: outbox.orgId,
        business: outbox.business,
        familyKey: barrier.familyKey,
        claimToken: barrier.claimToken,
        state: "unknown",
        lastError: delivered.error,
        now,
      });
      await markOutbox(input.query, outbox.id, claimToken, "unknown", delivered.error, { deliveryState: "unknown" }, now);
      const lockback = await lockbackAfterFatalSend(input.query, "stage2-unknown-lockback");
      return { ...empty("unknown", "unknown", "unknown"), ...lockback, row: await readEmailOutbox(input.query, outbox.id) };
    }
    try {
      await failCleanPrePost({ query: input.query, outbox, claimToken, barrier, reason: delivered.error, now });
    } catch {
      return { ...empty("pre_post_cas_failed", "sending", "blocked"), row: await readEmailOutbox(input.query, outbox.id) };
    }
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
    const lockback = await lockbackAfterFatalSend(input.query, "stage2-fatal-lockback");
    return {
      ok: false,
      sent: false,
      blocked: true,
      status: "unknown",
      reason: "post_send_commit_failed",
      deliveryState: "unknown",
      providerMessageId: delivered.providerMessageId,
      row: await readEmailOutbox(input.query, outbox.id),
      ...lockback,
    };
  }
}

function recoverableStatus(status: string, barrierState?: string): boolean {
  return status === "unknown" || status === "sending" || barrierState === "stranded" || barrierState === "post_send_db_failed" || barrierState === "accepted_unverified";
}

function logRecovery(stage: string, started: number, result: { ok: boolean; reason?: string }) {
  const payload = {
    scope: "gmail_reconcile",
    stage,
    durationMs: Date.now() - started,
    ok: result.ok,
    reason: (result.reason ?? "").slice(0, 80),
  };
  if (result.ok) console.info(JSON.stringify(payload));
  else console.error(JSON.stringify(payload));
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
  deadlineMs?: number;
}): Promise<ProductionSendResult> {
  const env = input.env ?? process.env;
  const started = Date.now();
  const deadlineMs = input.deadlineMs ?? (Date.now() + PRODUCTION_GMAIL_RECONCILE_BUDGET_MS);
  const now = input.now ?? await readDbClock(input.query);
  if (!invoiceGmailProductionReconcileEnabled(env)) return empty("production_reconcile_off", "disabled", "disabled");
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return empty("missing", "missing");
  if (current.payload.productionGmail !== true) return empty("not_production_row", current.status);
  if (current.orgId !== DEFAULT_ORG_ID) return empty("ownership_mismatch", current.status);
  if (input.business && current.business !== input.business) return empty("ownership_mismatch", current.status);
  if (input.invoiceId && current.invoiceId !== input.invoiceId) return empty("ownership_mismatch", current.status);
  if (current.status === "sent" && current.providerMessageId) {
    logRecovery("recovery_idempotent", started, { ok: true });
    return {
      ok: true,
      sent: true,
      blocked: false,
      status: "sent",
      reason: "",
      deliveryState: "sent_confirmed",
      providerMessageId: current.providerMessageId,
      row: current,
    };
  }
  const barrier = await readInvoiceFamilyBarrier({
    query: input.query,
    business: current.business,
    invoiceId: current.invoiceId ?? "",
    invoiceNumber: String(current.payload.invoiceNumber ?? ""),
    revisionKey: current.revisionKey,
    rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
  });
  if (!barrier) return empty("family_barrier_missing", current.status);
  if (barrier.outboxId && barrier.outboxId !== current.id) return empty("family_barrier_mismatch", current.status);
  if (barrier.orgId !== current.orgId || barrier.business !== current.business) return empty("family_barrier_mismatch", current.status);
  if (!recoverableStatus(current.status, barrier.state)) return empty("not_recoverable", current.status);
  const modeRaw = (env[INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV] ?? "").trim();
  const mode = modeRaw === "gmail_readonly_query" ? "gmail_readonly_query" : modeRaw === "gmail_metadata_bounded" ? "gmail_metadata_bounded" : null;
  const scope = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? GMAIL_METADATA_SCOPE).trim();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  if (!mode || !mailbox) return { ...empty("manual_reconcile_required", current.status, "unknown"), row: current };
  let attempts: { n: number; attempt_no: number | null; claim_token: string | null; family_key: string | null }[];
  try {
    attempts = await input.query<{ n: number; attempt_no: number | null; claim_token: string | null; family_key: string | null }>(
      `SELECT count(*)::int AS n, min(attempt_no)::int AS attempt_no, min(claim_token) AS claim_token, min(family_key) AS family_key
         FROM platform.invoice_gmail_send_attempt_ledger
        WHERE outbox_id = $1::uuid AND org_id = $2 AND business = $3`,
      [current.id, current.orgId, current.business],
    );
  } catch {
    logRecovery("attempt_ledger", started, { ok: false, reason: "attempt_ledger_unavailable" });
    return { ...empty("attempt_ledger_unavailable", current.status, "unknown"), row: current };
  }
  if (!attempts[0] || Number(attempts[0].n) !== 1 || Number(attempts[0].attempt_no ?? 0) !== 1) {
    logRecovery("attempt_ledger", started, { ok: false, reason: "attempt_ledger_not_unique" });
    return { ...empty("attempt_ledger_not_unique", current.status, "unknown"), row: current };
  }
  if ((attempts[0].claim_token ?? "") !== barrier.claimToken || (attempts[0].family_key ?? "") !== barrier.familyKey) {
    return { ...empty("attempt_ledger_barrier_mismatch", current.status, "unknown"), row: current };
  }
  if (barrier.outboxId !== current.id) return empty("family_barrier_mismatch", current.status);
  const { pinnedUnknownEmoroDuplicateProof, UNKNOWN_EMORO_OUTBOX_ID, UNKNOWN_EMORO_SESSION_ID, readPinnedUnknownEmoroEvidence } = await import("@/lib/platform/gmail-production/unknown-emoro-evidence");
  const pinnedRow = current.id === UNKNOWN_EMORO_OUTBOX_ID;
  let pinned = false;
  if (pinnedRow) {
    const evidence = readPinnedUnknownEmoroEvidence();
    if (!evidence.ok) return { ...empty("pinned_evidence_required", current.status, "unknown"), row: current };
    if (mailbox !== evidence.evidence.mailbox) return { ...empty("mailbox_identity_mismatch", current.status, "unknown"), row: current };
    const invoiceNumber = String(current.payload.invoiceNumber ?? "");
    const derivedSession = await readSessionIdForInvoice(input.query, invoiceNumber)
      ?? (await input.query<{ session_id: string }>(
        `SELECT session_id::text AS session_id FROM platform.invoice_gmail_session_fixture WHERE invoice_number = $1`,
        [invoiceNumber],
      ).catch(() => []))[0]?.session_id
      ?? null;
    if (derivedSession !== UNKNOWN_EMORO_SESSION_ID) {
      return { ...empty("pinned_session_mismatch", current.status, "unknown"), row: current };
    }
    const session = await input.query<{ status: string }>(
      `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
      [derivedSession],
    ).catch(() => []);
    if (!session[0] || session[0].status !== "revoked") {
      return { ...empty("session_not_revoked", current.status, "unknown"), row: current };
    }
    pinned = pinnedUnknownEmoroDuplicateProof({
      outboxId: current.id,
      providerMessageId: current.providerMessageId,
      sessionId: derivedSession,
      attemptNo: 1,
    });
    if (!pinned) return { ...empty("pinned_evidence_required", current.status, "unknown"), row: current };
  }
  const baseline = Number(attempts[0].attempt_no ?? 0) === 1 ? readGmailSentBaseline(current.payload) : null;
  if (baseline) {
    const capturedAt = Date.parse(baseline.capturedAt);
    const claimedAt = current.claimedAt ? Date.parse(current.claimedAt) : NaN;
    if (baseline.outboxId !== current.id || !Number.isFinite(capturedAt) || !Number.isFinite(claimedAt) || capturedAt > claimedAt) {
      return { ...empty("baseline_mismatch", current.status, "unknown"), row: current };
    }
  }
  const reconcileStarted = Date.now();
  const scanned = await reconcileGmailSentByOutboxRef({
    client: input.gmail,
    mode,
    scope,
    storedProviderMessageId: current.providerMessageId || undefined,
    deadlineMs,
    pinnedDuplicateProof: pinned,
    baseline: pinned ? null : baseline,
    target: {
      reconciliationRef: current.reconciliationRef,
      from: String(current.payload.from ?? productionSendAs(current.business).header),
      to: String(current.payload.to ?? ""),
      subject: String(current.payload.subject ?? ""),
      claimedAt: current.claimedAt ?? current.updatedAt,
      mailbox,
    },
  });
  if (!scanned.ok) {
    const reason = scanned.detail === "provider_message_id_mismatch" ? "provider_message_id_mismatch" : "manual_reconcile_required";
    logRecovery("recovery_scan", started, { ok: false, reason: scanned.detail });
    return { ...empty(reason, current.status, "unknown"), row: current };
  }
  if (!/^<[^<>\s]+@[^<>\s]+>$/.test(scanned.deliveredRfcMessageId.trim())) {
    return { ...empty("rfc_message_id_required", current.status, "unknown"), row: current };
  }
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
            baselineEvidence: {
              baselineIdCount: baseline?.idCount ?? baseline?.ids.length ?? 0,
              captureDurationMs: baseline?.captureDurationMs ?? null,
              newIdCount: scanned.newIdCount ?? null,
              reconcileDurationMs: Date.now() - reconcileStarted,
            },
          }),
          current.reconciliationRef,
        ],
      );
      if (!updated[0]) throw new Error("reconcile_cas_failed");
      const locked = await readInvoiceFamilyBarrier({
        query: tx,
        business: current.business,
        invoiceId: current.invoiceId ?? "",
        invoiceNumber: String(current.payload.invoiceNumber ?? ""),
        revisionKey: current.revisionKey,
        rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
      });
      if (!locked || (locked.outboxId && locked.outboxId !== current.id)) throw new Error("family_barrier_mismatch");
      const moved = await transitionInvoiceFamilyBarrier({
        query: tx,
        business: current.business,
        familyKey: locked.familyKey,
        claimToken: locked.claimToken,
        state: "sent",
        now,
      });
      if (!moved) throw new Error("barrier_update_failed");
      return asEmailOutboxRow(updated[0]);
    });
    logRecovery("recovery_cas", started, { ok: true });
    return {
      ok: true,
      sent: true,
      blocked: false,
      status: "sent",
      reason: "",
      deliveryState: "sent_confirmed",
      providerMessageId: scanned.providerMessageId,
      row: stored,
      baselineEvidence: {
        baselineIdCount: baseline?.idCount ?? baseline?.ids.length ?? 0,
        captureDurationMs: baseline?.captureDurationMs ?? null,
        newIdCount: scanned.newIdCount ?? null,
        reconcileDurationMs: Date.now() - reconcileStarted,
      },
    };
  } catch {
    const latest = await readEmailOutbox(input.query, current.id);
    if (latest?.status === "sent" && latest.providerMessageId === scanned.providerMessageId) {
      logRecovery("recovery_cas", started, { ok: true, reason: "idempotent_retry" });
      return {
        ok: true,
        sent: true,
        blocked: false,
        status: "sent",
        reason: "",
        deliveryState: "sent_confirmed",
        providerMessageId: latest.providerMessageId,
        row: latest,
      };
    }
    logRecovery("recovery_cas", started, { ok: false, reason: "reconcile_cas_failed" });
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
  overallOk: boolean;
  writes: number;
  flags: Record<string, boolean>;
  schema068: boolean;
  profile?: string;
  reason: string;
}> {
  const env = input.env ?? process.env;
  const flags = {
    send: invoiceGmailProductionSendEnabled(env),
    customer: invoiceGmailProductionCustomerSendEnabled(env),
    reconcile: invoiceGmailProductionReconcileEnabled(env),
    stage2: invoiceGmailProductionStage2ProbeEnabled(env),
  };
  const schema068 = await detectStage1SchemaReady(input.query);
  const fail = (reason: string, profile?: string) => ({
    ok: false, overallOk: false, writes: 0, flags, schema068, profile, reason,
  });
  if (!invoiceGmailProductionStage2ProbeEnabled(env)) return fail("stage2_probe_off");
  if (!schema068) return fail("schema_068_required");
  if (flags.send || flags.customer || flags.reconcile) return fail("production_flags_must_stay_off");
  if (!input.gmail) return fail("gmail_client_required");
  if (input.probeMessageId !== undefined && input.probeMessageId.trim() && !STAGE2_PASSED_PROBES.some((probe) => probe.id === input.probeMessageId!.trim())) {
    return fail("probe_id_rejected");
  }
  const profile = await input.gmail.getProfile();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
  if ((profile.emailAddress ?? "").trim().toLowerCase() !== mailbox) {
    return fail("mailbox_identity_mismatch", profile.emailAddress ?? "");
  }
  const rfcIds: string[] = [];
  for (const probe of STAGE2_PASSED_PROBES) {
    const message = await input.gmail.getMessage({
      userId: "me",
      id: probe.id,
      format: "metadata",
      metadataHeaders: ["X-ORO-Outbox-Ref", "Message-ID", "From", "To", "Subject"],
    });
    const verified = verifyStage2ProbeMetadata({ probeId: probe.id, mailbox, message });
    if (!verified.ok) return fail(verified.reason, profile.emailAddress ?? "");
    rfcIds.push(verified.rfcMessageId);
  }
  if (!stage2RfcMessageIdsAreDistinct(rfcIds)) return fail("probe_rfc_message_id_duplicate", profile.emailAddress ?? "");
  return { ok: true, overallOk: true, writes: 0, flags, schema068, profile: profile.emailAddress ?? "", reason: "" };
}

export { EMAIL_OUTBOX_REF_HEADER, DEFAULT_ORG_ID, productionGmailSendReady, UNDO_SEND_WINDOW_MS };
