import type { Query } from "@/lib/jobs/queries";
import { emailOutboxIdempotencyKey } from "@/lib/platform/outbox/idempotency";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { cancelEmailOutbox, claimDueEmailOutbox, readEmailOutbox } from "@/lib/platform/outbox/store";
import { emailOutboxBlindRetryAllowed, markEmailUnknown } from "@/lib/platform/outbox/state";
import { reconcileOutboxEmail } from "@/lib/platform/outbox/reconcile";
import { EMAIL_OUTBOX_REF_HEADER, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";
import type { InvoiceDelivery } from "@/lib/platform/billing/invoice-send";

export const INVOICE_A8_OUTBOX_FLAG = "INVOICE_A8_OUTBOX_ENABLED";

export function invoiceA8OutboxEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[INVOICE_A8_OUTBOX_FLAG] === "1";
}

export type InvoiceOutboxAttachment = {
  filename: string;
  contentType: string;
  bytes: number;
};

export type MockMailTransport = {
  kind: "mock";
  send(message: InvoiceDelivery & { headers: Record<string, string> }): Promise<
    | { ok: true; mocked: true }
    | { ok: false; timeout: true; error: string }
    | { ok: false; timeout: false; error: string }
  >;
};

const MARK_UNKNOWN_SQL = `
UPDATE platform.email_outbox
SET status = 'unknown',
    last_error = $2,
    updated_at = $3
WHERE id = $1::uuid
  AND status = 'sending'
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const UPDATE_PAYLOAD_SQL = `
UPDATE platform.email_outbox
SET payload = $2::jsonb,
    updated_at = $3
WHERE id = $1::uuid
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

export function dualInvoicePdfAttachments(input: {
  invoiceNumber: string;
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
}): InvoiceDelivery["attachments"] {
  const base = input.invoiceNumber.trim() || "tax-invoice";
  return [
    { filename: `${base}_Tax-Invoice.pdf`, content: Buffer.from(input.taxInvoicePdf), contentType: "application/pdf" },
    { filename: `${base}_Work-Summary.pdf`, content: Buffer.from(input.companionPdf), contentType: "application/pdf" },
  ];
}

export async function enqueueInvoiceOutbox(input: {
  query: Query;
  notionId: string;
  business: InvoiceBusiness;
  jobId?: string;
  invoiceNumber: string;
  recipient: string;
  attachments: readonly InvoiceOutboxAttachment[];
  now?: Date;
  failAttachmentWrite?: boolean;
}): Promise<{ queued: boolean; blocked: boolean; reason: string; row: EmailOutboxRow | null }> {
  const gate = await assertInvoiceSendAllowed(input.query, { notionId: input.notionId, business: input.business });
  if (!gate.ok) return { queued: false, blocked: true, reason: gate.reason, row: null };
  if (input.attachments.length < 2 || !/_Tax-Invoice\.pdf$/.test(input.attachments[0]?.filename ?? "")) {
    return { queued: false, blocked: true, reason: "dual_pdf_required", row: null };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      const queued = await enqueueEmailOutbox(tx, {
        business: input.business,
        channel: "tax_invoice",
        jobId: input.jobId ?? null,
        invoiceId: input.notionId,
        idempotencyKey: emailOutboxIdempotencyKey({
          business: input.business,
          channel: "tax_invoice",
          jobId: input.jobId ?? input.notionId,
          invoiceId: input.invoiceNumber,
          purpose: "send",
          recipient: input.recipient,
        }),
        payload: {
          mockOnly: true,
          productionSent: false,
          attachments: input.attachments,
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

export async function cancelInvoiceOutbox(query: Query, id: string, now = new Date()) {
  return cancelEmailOutbox(query, id, now);
}

export async function claimAndDispatchInvoiceOutbox(input: {
  query: Query;
  notionId: string;
  business: InvoiceBusiness;
  transport: MockMailTransport;
  message: InvoiceDelivery;
  now?: Date;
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
  const now = input.now ?? new Date();
  const gate = await assertInvoiceSendAllowed(input.query, { notionId: input.notionId, business: input.business });
  if (!gate.ok) {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "blocked", reason: gate.reason, row: null };
  }
  const claimed = await runQueryTransaction(input.query, async (tx) => claimDueEmailOutbox(tx, { now, limit: 1 }));
  const row = claimed[0] ?? null;
  if (!row) {
    return { claimed: false, blocked: true, mockDelivered: false, productionSent: false, status: "missing", reason: "nothing_due", row: null };
  }
  const recheck = await assertInvoiceSendAllowed(input.query, { notionId: input.notionId, business: input.business });
  if (!recheck.ok) {
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: row.status, reason: recheck.reason, row };
  }
  const delivered = await input.transport.send({
    ...input.message,
    headers: { [EMAIL_OUTBOX_REF_HEADER]: row.reconciliationRef },
  });
  if (!delivered.ok && delivered.timeout) {
    const unknown = markEmailUnknown(row, { now, error: delivered.error, claimToken: row.claimToken ?? undefined });
    if (unknown.ok) {
      await input.query(MARK_UNKNOWN_SQL, [row.id, unknown.row.lastError, now.toISOString()]);
    }
    const stored = await readEmailOutbox(input.query, row.id);
    return {
      claimed: true,
      blocked: true,
      mockDelivered: false,
      productionSent: false,
      status: stored?.status ?? "unknown",
      reason: "unknown",
      row: stored,
    };
  }
  if (!delivered.ok) {
    return { claimed: true, blocked: true, mockDelivered: false, productionSent: false, status: row.status, reason: delivered.error, row };
  }
  const payload = {
    ...row.payload,
    mockOnly: true,
    mockDelivered: true,
    productionSent: false,
  };
  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(UPDATE_PAYLOAD_SQL, [
    row.id,
    JSON.stringify(payload),
    now.toISOString(),
  ]);
  const stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(input.query, row.id);
  return {
    claimed: true,
    blocked: false,
    mockDelivered: true,
    productionSent: false,
    status: stored?.status ?? "sending",
    reason: "",
    row: stored,
  };
}

export function invoiceOutboxBlindRetryAllowed(status: EmailOutboxRow["status"]): boolean {
  return emailOutboxBlindRetryAllowed(status);
}

export function reconcileInvoiceOutboxNeverFabricatesSent(
  row: EmailOutboxRow,
  evidence: { smtpMessageId?: string; reconciliationRef?: string; subject?: string },
): { matched: boolean; fabricatedSent: false } {
  const match = reconcileOutboxEmail(row, evidence);
  return { matched: match.matched, fabricatedSent: false };
}

export { UNDO_SEND_WINDOW_MS, EMAIL_OUTBOX_REF_HEADER };
