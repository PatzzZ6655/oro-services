import {
  cancelQueuedInvoiceDelivery,
  emptyInvoiceLifecycle,
  issueInvoiceDocument,
  legacyInvoiceStatusProjection,
  markInvoicePaid,
  queueInvoiceDelivery,
  type InvoiceLifecycleState,
} from "@/lib/platform/invoices/lifecycle";
import { emailOutboxIdempotencyKey } from "@/lib/platform/outbox/idempotency";
import { planEmailOutboxEnqueue } from "@/lib/platform/outbox/enqueue";
import { cancelQueuedEmail } from "@/lib/platform/outbox/state";
import { undoWindowOpen } from "@/lib/platform/outbox/schedule";
import { UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { buildInvoiceEditorPreview } from "@/lib/platform/invoices/editor/preview";
import type { InvoiceEditorDraft, InvoiceEditorStagingState } from "@/lib/platform/invoices/editor/types";

export type InvoiceEditorStagingResult = {
  ok: boolean;
  draftOnly: true;
  liveSend: false;
  writesDatabase: false;
  message: string;
  lifecycle: InvoiceLifecycleState;
  outbox: EmailOutboxRow | null;
  undoOpen: boolean;
  undoWindowMs: number;
  legacyStatus: string;
};

function asLifecycle(value: unknown): InvoiceLifecycleState {
  const empty = emptyInvoiceLifecycle();
  if (!value || typeof value !== "object") return empty;
  const row = value as Partial<InvoiceLifecycleState>;
  return {
    ...empty,
    ...row,
    documentStatus: row.documentStatus ?? empty.documentStatus,
    deliveryStatus: row.deliveryStatus ?? empty.deliveryStatus,
    paymentStatus: row.paymentStatus ?? empty.paymentStatus,
  };
}

function asOutbox(value: unknown): EmailOutboxRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as EmailOutboxRow;
  if (typeof row.id !== "string" || typeof row.status !== "string") return null;
  return row;
}

export function parseInvoiceEditorStaging(input: unknown): InvoiceEditorStagingState {
  const row = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  return {
    lifecycle: asLifecycle(row.lifecycle),
    outbox: asOutbox(row.outbox),
  };
}

function result(
  draft: InvoiceEditorDraft,
  lifecycle: InvoiceLifecycleState,
  outbox: EmailOutboxRow | null,
  ok: boolean,
  message: string,
  now: Date,
): InvoiceEditorStagingResult {
  return {
    ok,
    draftOnly: true,
    liveSend: false,
    writesDatabase: false,
    message,
    lifecycle,
    outbox,
    undoOpen: outbox ? undoWindowOpen(outbox, now) : false,
    undoWindowMs: UNDO_SEND_WINDOW_MS,
    legacyStatus: legacyInvoiceStatusProjection(lifecycle, draft.kind),
  };
}

/**
 * Draft-only undo-send preview. Plans the 10-minute outbox hold in memory.
 * Does not write Neon, Google Docs, or Gmail.
 */
export function stageInvoiceEditorSend(
  draft: InvoiceEditorDraft,
  staging: InvoiceEditorStagingState,
  now = new Date(),
): InvoiceEditorStagingResult {
  const preview = buildInvoiceEditorPreview(draft);
  if (!preview.pricing) {
    return result(draft, staging.lifecycle, staging.outbox, false, preview.pricingError || "Price the visit before staging send.", now);
  }
  if (!draft.recipientEmail || !draft.recipientEmail.includes("@")) {
    return result(draft, staging.lifecycle, staging.outbox, false, "Add a recipient email before the undo-send preview.", now);
  }

  const issued = staging.lifecycle.documentStatus === "draft"
    ? issueInvoiceDocument(staging.lifecycle)
    : { ok: true as const, state: staging.lifecycle };
  if (!issued.ok) return result(draft, issued.state, staging.outbox, false, issued.reason, now);

  const queued = queueInvoiceDelivery(issued.state);
  if (!queued.ok) return result(draft, queued.state, staging.outbox, false, queued.reason, now);

  const outbox = planEmailOutboxEnqueue({
    business: draft.billingEntity,
    channel: "tax_invoice",
    invoiceId: draft.invoiceNumber,
    idempotencyKey: emailOutboxIdempotencyKey({
      business: draft.billingEntity,
      channel: "tax_invoice",
      invoiceId: draft.invoiceNumber,
      purpose: "undo-preview",
      recipient: draft.recipientEmail,
    }),
    payload: {
      draftOnly: true,
      liveSend: false,
      invoiceNumber: draft.invoiceNumber,
      recipientEmail: draft.recipientEmail,
    },
  }, now, staging.outbox?.id ?? "draft-invoice-editor");

  return result(
    draft,
    queued.state,
    outbox,
    true,
    "Undo-send preview queued for 10 minutes. Nothing was emailed.",
    now,
  );
}

export function undoInvoiceEditorSend(
  draft: InvoiceEditorDraft,
  staging: InvoiceEditorStagingState,
  now = new Date(),
): InvoiceEditorStagingResult {
  if (!staging.outbox) {
    return result(draft, staging.lifecycle, null, false, "There is no undo-send preview to cancel.", now);
  }
  const canceled = cancelQueuedEmail(staging.outbox, now);
  if (!canceled.ok) return result(draft, staging.lifecycle, staging.outbox, false, canceled.reason, now);
  const delivery = cancelQueuedInvoiceDelivery(staging.lifecycle);
  if (!delivery.ok) return result(draft, delivery.state, canceled.row, false, delivery.reason, now);
  return result(draft, delivery.state, canceled.row, true, "Undo-send preview canceled. Delivery is back to not sent. Nothing was emailed.", now);
}

export function markInvoiceEditorPaidPreview(
  draft: InvoiceEditorDraft,
  staging: InvoiceEditorStagingState,
  now = new Date(),
): InvoiceEditorStagingResult {
  const preview = buildInvoiceEditorPreview(draft);
  const total = preview.pricing?.totalIncGstCents ?? 0;
  const paid = markInvoicePaid(staging.lifecycle, {
    paidAt: now.toISOString(),
    paidAmountCents: total,
    invoiceTotalCents: total,
    paidSource: "invoice-editor-preview",
  });
  if (!paid.ok) {
    return result(draft, paid.state, staging.outbox, false, paid.reason, now);
  }
  return result(draft, paid.state, staging.outbox, true, "Mark as paid preview applied on this draft only.", now);
}

export function invoiceEditorLifecycleView(
  draft: InvoiceEditorDraft,
  staging: InvoiceEditorStagingState,
  now = new Date(),
): InvoiceEditorStagingResult {
  return result(
    draft,
    staging.lifecycle,
    staging.outbox,
    true,
    "Draft only. Live invoice generation and Gmail sending stay unchanged.",
    now,
  );
}
