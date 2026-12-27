import { createHash } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import { cancelQueuedEmail } from "@/lib/platform/outbox/state";
import type { EmailOutboxConflict, EmailOutboxSuccess } from "@/lib/platform/outbox/types";
import {
  readTrustedLiveRevision,
  type IsolatedLiveRevisionReader,
  type TrustedIsolatedExportRegistry,
} from "@/lib/platform/invoices/native-v4-export-registry";
import { A8_ISOLATED_FOLDER_ID } from "@/lib/platform/invoices/native-v4-ids";
import { emailOutboxBlindRetryAllowed } from "@/lib/platform/outbox/state";
import { reconcileOutboxEmail } from "@/lib/platform/outbox/reconcile";
import { DEFAULT_ORG_ID, EMAIL_OUTBOX_REF_HEADER, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";
import type { InvoiceDelivery } from "@/lib/platform/billing/invoice-send";

export const INVOICE_A8_OUTBOX_FLAG = "INVOICE_A8_OUTBOX_ENABLED";
export const A8_MOCK_CHANNEL = "tax_invoice";
export const A8_SYNTHETIC_RECIPIENT = /^[a-z0-9._%+-]+@example\.invalid$/i;

export function invoiceA8OutboxEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[INVOICE_A8_OUTBOX_FLAG] === "1";
}

export function isSyntheticA8Recipient(recipient: string): boolean {
  return A8_SYNTHETIC_RECIPIENT.test(recipient.trim());
}

export type InvoiceOutboxAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
  sha256: string;
};

export type MockMailTransport = {
  kind: "mock";
  send(message: InvoiceDelivery & { headers: Record<string, string> }): Promise<
    | { ok: true; mocked: true }
    | { ok: false; timeout: true; error: string }
    | { ok: false; timeout: false; error: string }
  >;
};

const CLAIM_SCOPED_MOCK_SQL = `
WITH due AS (
  SELECT id
  FROM platform.email_outbox
  WHERE status = 'queued'
    AND scheduled_send_at <= $1
    AND canceled_at IS NULL
    AND org_id = $2
    AND business = $3
    AND invoice_id = $4
    AND channel = $5
    AND payload->>'isolatedMock' = 'true'
  ORDER BY scheduled_send_at, created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE platform.email_outbox AS outbox
SET status = 'sending',
    claimed_at = $1,
    claim_token = $6,
    attempt_count = outbox.attempt_count + 1,
    updated_at = $1
FROM due
WHERE outbox.id = due.id
RETURNING
  outbox.id::text AS id, outbox.org_id, outbox.business, outbox.job_id, outbox.invoice_id,
  outbox.channel, outbox.idempotency_key, outbox.status, outbox.scheduled_send_at,
  outbox.canceled_at, outbox.claimed_at, outbox.claim_token, outbox.sent_at,
  outbox.smtp_message_id, outbox.reconciliation_ref, outbox.attempt_count, outbox.last_error,
  outbox.payload, outbox.created_at, outbox.updated_at
`.trim();

const MARK_UNKNOWN_SQL = `
UPDATE platform.email_outbox
SET status = 'unknown', last_error = $3, updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const MARK_FAILED_SQL = `
UPDATE platform.email_outbox
SET status = 'failed', last_error = $3, updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const MARK_MOCK_SQL = `
UPDATE platform.email_outbox
SET status = 'mock_delivered',
    payload = payload || $3::jsonb,
    last_error = '',
    updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const ACTIVE_SEND_SQL = `
SELECT id::text AS id, status, idempotency_key, payload
  FROM platform.email_outbox
 WHERE org_id = $1
   AND business = $2
   AND invoice_id = $3
   AND channel = $4
   AND status IN ('queued', 'sending', 'unknown', 'mock_delivered', 'sent')
   AND canceled_at IS NULL
 FOR UPDATE
`.trim();

export function sha256Buffer(content: Buffer | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function dualInvoicePdfAttachments(input: {
  invoiceNumber: string;
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
}): InvoiceOutboxAttachment[] {
  const base = input.invoiceNumber.trim() || "tax-invoice";
  const tax = Buffer.from(input.taxInvoicePdf);
  const companion = Buffer.from(input.companionPdf);
  return [
    { filename: `${base}_Tax-Invoice.pdf`, contentType: "application/pdf", content: tax, sha256: sha256Buffer(tax) },
    { filename: `${base}_Work-Summary.pdf`, contentType: "application/pdf", content: companion, sha256: sha256Buffer(companion) },
  ];
}

export function invoiceOutboxIdempotencyKey(input: {
  business: InvoiceBusiness;
  invoiceId: string;
  lifecycleVersion: number;
}): string {
  return [
    DEFAULT_ORG_ID,
    input.business,
    A8_MOCK_CHANNEL,
    input.invoiceId.replace(/-/g, "").trim().toLowerCase(),
    "a8-send",
    String(input.lifecycleVersion),
  ].join(":");
}

function persistedAttachments(attachments: readonly InvoiceOutboxAttachment[]) {
  return attachments.map((item) => ({
    filename: item.filename,
    contentType: item.contentType,
    sha256: item.sha256,
    contentBase64: item.content.toString("base64"),
    bytes: item.content.byteLength,
  }));
}

function payloadString(payload: Record<string, unknown>, key: string): string {
  return typeof payload[key] === "string" ? payload[key] : "";
}

function payloadNumber(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function attachmentHashes(payload: Record<string, unknown>): string[] {
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  return attachments.map((item) => {
    const row = item as { sha256?: string };
    return typeof row.sha256 === "string" ? row.sha256 : "";
  });
}

function deliveryFromPayload(row: EmailOutboxRow): InvoiceDelivery | null {
  const payload = row.payload;
  const recipient = typeof payload.recipient === "string" ? payload.recipient : "";
  const subject = typeof payload.subject === "string" ? payload.subject : "";
  const text = typeof payload.text === "string" ? payload.text : "";
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (!recipient || !subject || attachments.length < 2) return null;
  const decoded = attachments.map((item) => {
    const rowItem = item as { filename?: string; contentType?: string; contentBase64?: string; sha256?: string };
    const content = Buffer.from(rowItem.contentBase64 ?? "", "base64");
    if (!rowItem.filename || sha256Buffer(content) !== rowItem.sha256) return null;
    return { filename: rowItem.filename, content, contentType: rowItem.contentType ?? "application/pdf" };
  });
  if (decoded.some((item) => !item)) return null;
  if (!decoded[0]?.filename.endsWith("_Tax-Invoice.pdf")) return null;
  return { to: recipient, subject, text, attachments: decoded as InvoiceDelivery["attachments"] };
}

function boundPayloadMatches(
  row: EmailOutboxRow,
  gate: { invoiceNumber: string; amountExGst: string; lifecycleVersion: number },
  liveRevisionId: string,
): string | null {
  const payload = row.payload;
  if (payloadString(payload, "invoiceNumber") !== gate.invoiceNumber) return "invoice_mismatch";
  if (payloadString(payload, "amountExGst") !== gate.amountExGst) return "amount_mismatch";
  if (payloadNumber(payload, "lifecycleVersion") !== gate.lifecycleVersion) return "version_mismatch";
  const revisionId = payloadString(payload, "revisionId");
  if (!revisionId || !liveRevisionId.trim() || liveRevisionId !== revisionId) return "revision_mismatch";
  const hashes = attachmentHashes(payload);
  if (hashes.length < 2 || hashes.some((hash) => hash.length !== 64)) return "attachment_hash_mismatch";
  if (payloadString(payload, "taxInvoiceSha256") !== hashes[0] || payloadString(payload, "companionSha256") !== hashes[1]) {
    return "attachment_hash_mismatch";
  }
  return null;
}

export async function enqueueInvoiceOutbox(input: {
  query: Query;
  notionId: string;
  business: InvoiceBusiness;
  jobId?: string;
  invoiceNumber: string;
  amountExGst?: string;
  recipient: string;
  subject: string;
  text: string;
  attachments: readonly InvoiceOutboxAttachment[];
  revisionId: string;
  docId?: string;
  now?: Date;
  failAttachmentWrite?: boolean;
}): Promise<{ queued: boolean; blocked: boolean; reason: string; row: EmailOutboxRow | null }> {
  if (!isSyntheticA8Recipient(input.recipient)) {
    return { queued: false, blocked: true, reason: "synthetic_recipient_required", row: null };
  }
  if (!input.revisionId.trim()) {
    return { queued: false, blocked: true, reason: "revision_mismatch", row: null };
  }
  if (input.attachments.length < 2 || !input.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf")) {
    return { queued: false, blocked: true, reason: "dual_pdf_required", row: null };
  }
  if (input.attachments.some((item) => item.content.byteLength < 8 || item.sha256 !== sha256Buffer(item.content))) {
    return { queued: false, blocked: true, reason: "attachment_hash_mismatch", row: null };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      const gate = await assertInvoiceSendAllowed(tx, {
        notionId: input.notionId,
        business: input.business,
        lock: true,
        invoiceNumber: input.invoiceNumber,
        amountExGst: input.amountExGst,
      });
      if (!gate.ok) return { queued: false, blocked: true, reason: gate.reason, row: null };
      const active = await tx<{ id: string; status: string; idempotency_key: string }>(ACTIVE_SEND_SQL, [
        DEFAULT_ORG_ID,
        input.business,
        input.notionId,
        A8_MOCK_CHANNEL,
      ]);
      const idempotencyKey = invoiceOutboxIdempotencyKey({
        business: input.business,
        invoiceId: input.notionId,
        lifecycleVersion: gate.lifecycleVersion,
      });
      if (active.some((row) => row.idempotency_key !== idempotencyKey)) {
        return { queued: false, blocked: true, reason: "active_send_exists", row: null };
      }
      const queued = await enqueueEmailOutbox(tx, {
        business: input.business,
        channel: A8_MOCK_CHANNEL,
        jobId: input.jobId ?? null,
        invoiceId: input.notionId,
        idempotencyKey,
        payload: {
          mockOnly: true,
          isolatedMock: true,
          productionSent: false,
          recipient: input.recipient.trim(),
          subject: input.subject,
          text: input.text,
          invoiceNumber: gate.invoiceNumber,
          amountExGst: gate.amountExGst,
          lifecycleVersion: gate.lifecycleVersion,
          revisionId: input.revisionId.trim(),
          docId: input.docId ?? "",
          taxInvoiceSha256: input.attachments[0]!.sha256,
          companionSha256: input.attachments[1]!.sha256,
          attachments: persistedAttachments(input.attachments),
        },
      }, input.now ?? new Date());
      if (!queued.row) return { queued: false, blocked: true, reason: queued.reason, row: null };
      if (input.failAttachmentWrite) throw new Error("attachment write failed");
      return { queued: queued.queued || queued.idempotent, blocked: false, reason: queued.reason, row: queued.row };
    });
  } catch {
    return { queued: false, blocked: true, reason: "transaction_failed", row: null };
  }
}

const CANCEL_SCOPED_MOCK_SQL = `
UPDATE platform.email_outbox
SET status = 'canceled',
    canceled_at = $6,
    updated_at = $6
WHERE id = $1::uuid
  AND org_id = $2
  AND business = $3
  AND invoice_id = $4
  AND channel = $5
  AND payload->>'isolatedMock' = 'true'
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

export async function cancelInvoiceOutbox(
  query: Query,
  input: { id: string; notionId: string; business: InvoiceBusiness; now?: Date },
): Promise<EmailOutboxSuccess | EmailOutboxConflict> {
  const now = input.now ?? new Date();
  return runQueryTransaction(query, async (tx) => {
    const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
      `SELECT id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
              scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
              reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
         FROM platform.email_outbox
        WHERE id = $1::uuid
        FOR UPDATE`,
      [input.id],
    );
    const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
    if (!current) return { ok: false, conflict: true, status: "missing", reason: "This email is not in the outbox." };
    if (
      current.orgId !== DEFAULT_ORG_ID
      || current.business !== input.business
      || current.invoiceId !== input.notionId
      || current.channel !== A8_MOCK_CHANNEL
      || current.payload.isolatedMock !== true
    ) {
      return { ok: false, conflict: true, status: current.status, reason: "This email is not an isolated mock invoice send." };
    }
    const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CANCEL_SCOPED_MOCK_SQL, [
      input.id,
      DEFAULT_ORG_ID,
      input.business,
      input.notionId,
      A8_MOCK_CHANNEL,
      now.toISOString(),
    ]);
    const row = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(tx, input.id);
    if (!row) return { ok: false, conflict: true, status: "missing", reason: "This email is not in the outbox." };
    if (updated[0]) return { ok: true, conflict: false, row };
    return cancelQueuedEmail(row, now);
  });
}

export async function claimAndDispatchInvoiceOutbox(input: {
  query: Query;
  notionId: string;
  business: InvoiceBusiness;
  transport: MockMailTransport;
  now?: Date;
  liveRevisionId: string;
  registry: TrustedIsolatedExportRegistry;
  liveReader: IsolatedLiveRevisionReader;
  swapRecipient?: string;
  swapAttachmentSha256?: string;
}): Promise<{
  claimed: boolean;
  blocked: boolean;
  mockDelivered: boolean;
  productionSent: boolean;
  status: string;
  reason: string;
  row: EmailOutboxRow | null;
}> {
  if (input.transport.kind !== "mock") {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason: "mock_transport_required", row: null };
  }
  if (input.swapRecipient || input.swapAttachmentSha256) {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason: "immutable_payload", row: null };
  }
  if (!input.liveRevisionId.trim()) {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason: "revision_mismatch", row: null };
  }
  if (!input.registry || !input.liveReader) {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason: "export_registry_required", row: null };
  }
  const now = input.now ?? new Date();
  const claimToken = crypto.randomUUID();
  let claimedRow: EmailOutboxRow | null = null;
  try {
    claimedRow = await runQueryTransaction(input.query, async (tx) => {
      const gate = await assertInvoiceSendAllowed(tx, { notionId: input.notionId, business: input.business, lock: true });
      if (!gate.ok) throw Object.assign(new Error(gate.reason), { code: "A8_GATE" });
      const claimed = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CLAIM_SCOPED_MOCK_SQL, [
        now.toISOString(),
        DEFAULT_ORG_ID,
        input.business,
        input.notionId,
        A8_MOCK_CHANNEL,
        claimToken,
      ]);
      const row = claimed[0] ? asEmailOutboxRow(claimed[0]) : null;
      if (!row) throw Object.assign(new Error("nothing_due"), { code: "A8_NONE" });
      if (row.invoiceId !== input.notionId || row.business !== input.business || row.channel !== A8_MOCK_CHANNEL) {
        throw Object.assign(new Error("claim_mismatch"), { code: "A8_GATE" });
      }
      const recheck = await assertInvoiceSendAllowed(tx, {
        notionId: row.invoiceId ?? "",
        business: row.business,
        lock: true,
        invoiceNumber: gate.invoiceNumber,
        amountExGst: gate.amountExGst,
        lifecycleVersion: gate.lifecycleVersion,
      });
      if (!recheck.ok) throw Object.assign(new Error(recheck.reason), { code: "A8_GATE" });
      const drift = boundPayloadMatches(row, recheck, input.liveRevisionId);
      if (drift) throw Object.assign(new Error(drift), { code: "A8_GATE" });
      const docId = payloadString(row.payload, "docId");
      const registered = input.registry.get(docId);
      if (!registered || registered.parentFolderId !== A8_ISOLATED_FOLDER_ID) {
        throw Object.assign(new Error("export_registry_mismatch"), { code: "A8_GATE" });
      }
      if (registered.business !== row.business || registered.revisionId !== input.liveRevisionId) {
        throw Object.assign(new Error("export_registry_mismatch"), { code: "A8_GATE" });
      }
      if (registered.taxInvoiceSha256 !== payloadString(row.payload, "taxInvoiceSha256")
        || registered.companionSha256 !== payloadString(row.payload, "companionSha256")) {
        throw Object.assign(new Error("attachment_hash_mismatch"), { code: "A8_GATE" });
      }
      try {
        readTrustedLiveRevision(input.liveReader, {
          docId,
          business: row.business,
          kind: registered.kind,
          liveRevisionId: input.liveRevisionId,
        });
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : "revision_mismatch"), { code: "A8_GATE" });
      }
      const recipient = payloadString(row.payload, "recipient");
      if (!isSyntheticA8Recipient(recipient)) {
        throw Object.assign(new Error("synthetic_recipient_required"), { code: "A8_GATE" });
      }
      return row;
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "query_error";
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason, row: null };
  }

  const message = deliveryFromPayload(claimedRow);
  if (!message) {
    await input.query(MARK_FAILED_SQL, [claimedRow.id, claimToken, "persisted payload is incomplete", now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimedRow.id);
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: stored?.status ?? "failed", reason: "immutable_payload", row: stored };
  }
  if (!isSyntheticA8Recipient(message.to)) {
    await input.query(MARK_FAILED_SQL, [claimedRow.id, claimToken, "synthetic recipient required", now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimedRow.id);
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: stored?.status ?? "failed", reason: "synthetic_recipient_required", row: stored };
  }

  let delivered: Awaited<ReturnType<MockMailTransport["send"]>>;
  try {
    delivered = await input.transport.send({
      ...message,
      headers: { [EMAIL_OUTBOX_REF_HEADER]: claimedRow.reconciliationRef },
    });
  } catch (error) {
    const text = error instanceof Error ? error.message : "transport threw";
    await input.query(MARK_UNKNOWN_SQL, [claimedRow.id, claimToken, text, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimedRow.id);
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: stored?.status ?? "unknown", reason: "unknown", row: stored };
  }

  if (!delivered.ok && delivered.timeout) {
    await input.query(MARK_UNKNOWN_SQL, [claimedRow.id, claimToken, delivered.error, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimedRow.id);
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: stored?.status ?? "unknown", reason: "unknown", row: stored };
  }
  if (!delivered.ok) {
    await input.query(MARK_FAILED_SQL, [claimedRow.id, claimToken, delivered.error, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimedRow.id);
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: stored?.status ?? "failed", reason: delivered.error, row: stored };
  }

  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(MARK_MOCK_SQL, [
    claimedRow.id,
    claimToken,
    JSON.stringify({ mockDelivered: true, productionSent: false, mockTerminal: true }),
    now.toISOString(),
  ]);
  const stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(input.query, claimedRow.id);
  return {
    claimed: true,
    blocked: false,
    mockDelivered: stored?.status === "mock_delivered",
    productionSent: false,
    status: stored?.status ?? "sending",
    reason: "",
    row: stored,
  };
}

export function invoiceOutboxBlindRetryAllowed(status: string): boolean {
  return emailOutboxBlindRetryAllowed(status as EmailOutboxRow["status"]);
}

export function reconcileInvoiceOutboxNeverFabricatesSent(
  row: EmailOutboxRow,
  evidence: { smtpMessageId?: string; reconciliationRef?: string; subject?: string },
): { matched: boolean; fabricatedSent: false } {
  const match = reconcileOutboxEmail(row, evidence);
  return { matched: match.matched, fabricatedSent: false };
}

export { UNDO_SEND_WINDOW_MS, EMAIL_OUTBOX_REF_HEADER };
