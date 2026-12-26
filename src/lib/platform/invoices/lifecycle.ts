import { notionPaidStatus } from "@/lib/platform/billing/invoice-paid";
import { notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";

export const documentStatuses = ["draft", "issued", "void", "superseded", "credited"] as const;
export type DocumentStatus = (typeof documentStatuses)[number];

export const deliveryStatuses = ["not_sent", "queued_undo", "sent", "delivery_unknown", "failed"] as const;
export type DeliveryStatus = (typeof deliveryStatuses)[number];

export const paymentStatuses = ["unpaid", "part_paid", "paid", "written_off"] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];

export type InvoiceLifecycleState = {
  documentStatus: DocumentStatus;
  deliveryStatus: DeliveryStatus;
  paymentStatus: PaymentStatus;
  voidedAt: string | null;
  voidReason: string | null;
  supersededByInvoiceId: string | null;
  creditNoteRef: string | null;
  paidAt: string | null;
  paidAmountCents: number | null;
  paidSource: string | null;
};

export type InvoiceLifecycleOk = { ok: true; state: InvoiceLifecycleState; idempotent?: boolean };
export type InvoiceLifecycleFail = { ok: false; reason: string; state: InvoiceLifecycleState };
export type InvoiceLifecycleResult = InvoiceLifecycleOk | InvoiceLifecycleFail;

export function emptyInvoiceLifecycle(): InvoiceLifecycleState {
  return {
    documentStatus: "draft",
    deliveryStatus: "not_sent",
    paymentStatus: "unpaid",
    voidedAt: null,
    voidReason: null,
    supersededByInvoiceId: null,
    creditNoteRef: null,
    paidAt: null,
    paidAmountCents: null,
    paidSource: null,
  };
}

function fail(state: InvoiceLifecycleState, reason: string): InvoiceLifecycleFail {
  return { ok: false, reason, state };
}

function ok(state: InvoiceLifecycleState, idempotent = false): InvoiceLifecycleOk {
  return { ok: true, state, idempotent };
}

function withDelivery(state: InvoiceLifecycleState, deliveryStatus: DeliveryStatus): InvoiceLifecycleState {
  return { ...state, deliveryStatus };
}

export function issueInvoiceDocument(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.documentStatus === "issued") return ok(state, true);
  if (state.documentStatus !== "draft") return fail(state, "Only a draft invoice can be issued.");
  return ok({ ...state, documentStatus: "issued" });
}

/** Queueing the invoice email changes delivery only. */
export function queueInvoiceDelivery(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.documentStatus !== "issued") return fail(state, "Issue the invoice before queueing the email.");
  if (state.deliveryStatus === "queued_undo") return ok(state, true);
  if (state.deliveryStatus === "sent" || state.deliveryStatus === "delivery_unknown") {
    return fail(state, "This invoice email was already sent or is awaiting reconciliation.");
  }
  return ok(withDelivery(state, "queued_undo"));
}

/** Canceling an undo-queued email returns delivery to not_sent. Document and payment stay put. */
export function cancelQueuedInvoiceDelivery(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.deliveryStatus === "not_sent") return ok(state, true);
  if (state.deliveryStatus !== "queued_undo") {
    return fail(state, "This invoice email is no longer in the undo window.");
  }
  return ok(withDelivery(state, "not_sent"));
}

export function markInvoiceDeliverySent(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.deliveryStatus === "sent") return ok(state, true);
  if (state.deliveryStatus !== "queued_undo" && state.deliveryStatus !== "delivery_unknown" && state.deliveryStatus !== "failed") {
    return fail(state, "Only a queued, failed, or unknown delivery can be marked sent.");
  }
  return ok(withDelivery(state, "sent"));
}

export function markInvoiceDeliveryUnknown(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.deliveryStatus === "delivery_unknown") return ok(state, true);
  if (state.deliveryStatus !== "queued_undo" && state.deliveryStatus !== "failed") {
    return fail(state, "Only a queued or failed delivery can become unknown.");
  }
  return ok(withDelivery(state, "delivery_unknown"));
}

export function markInvoiceDeliveryFailed(state: InvoiceLifecycleState): InvoiceLifecycleResult {
  if (state.deliveryStatus === "failed") return ok(state, true);
  if (state.deliveryStatus !== "queued_undo") return fail(state, "Only a queued delivery can be marked failed.");
  return ok(withDelivery(state, "failed"));
}

function paidLike(state: InvoiceLifecycleState): boolean {
  return state.paymentStatus === "paid" || state.paymentStatus === "part_paid";
}

function closedDocument(state: InvoiceLifecycleState): boolean {
  return state.documentStatus === "void" || state.documentStatus === "superseded" || state.documentStatus === "credited";
}

/** Issued unpaid invoices may be voided with a reason. Paid invoices need a credit note. */
export function voidInvoiceDocument(
  state: InvoiceLifecycleState,
  input: { reason: string; at: string },
): InvoiceLifecycleResult {
  const reason = input.reason.trim();
  if (!reason) return fail(state, "A void reason is required.");
  if (state.documentStatus === "void") return ok(state, true);
  if (closedDocument(state)) return fail(state, "This invoice is already closed.");
  if (paidLike(state)) return fail(state, "A paid invoice cannot be voided. Issue a credit note.");
  if (state.documentStatus !== "draft" && state.documentStatus !== "issued") {
    return fail(state, "This invoice cannot be voided.");
  }
  return ok({
    ...state,
    documentStatus: "void",
    voidedAt: input.at,
    voidReason: reason,
  });
}

export function supersedeInvoiceDocument(
  state: InvoiceLifecycleState,
  input: { reason: string; supersededByInvoiceId: string },
): InvoiceLifecycleResult {
  const reason = input.reason.trim();
  const nextId = input.supersededByInvoiceId.trim();
  if (!reason) return fail(state, "A supersede reason is required.");
  if (!nextId) return fail(state, "The replacement invoice id is required.");
  if (state.documentStatus === "superseded" && state.supersededByInvoiceId === nextId) return ok(state, true);
  if (state.documentStatus !== "issued") return fail(state, "Only an issued invoice can be superseded.");
  if (paidLike(state)) return fail(state, "A paid invoice cannot be superseded. Issue a credit note.");
  return ok({
    ...state,
    documentStatus: "superseded",
    supersededByInvoiceId: nextId,
    voidReason: reason,
  });
}

export function creditInvoiceDocument(
  state: InvoiceLifecycleState,
  input: { creditNoteRef: string; reason: string },
): InvoiceLifecycleResult {
  const ref = input.creditNoteRef.trim();
  const reason = input.reason.trim();
  if (!ref) return fail(state, "A credit note reference is required.");
  if (!reason) return fail(state, "A credit note reason is required.");
  if (state.documentStatus === "credited" && state.creditNoteRef === ref) return ok(state, true);
  if (state.documentStatus !== "issued") return fail(state, "Only an issued invoice can take a credit note.");
  return ok({
    ...state,
    documentStatus: "credited",
    creditNoteRef: ref,
    voidReason: reason,
  });
}

/**
 * Unified Mark as paid. Amount is the total received so far, in cents.
 * Void, superseded, credited, draft, and written-off invoices are rejected.
 */
export function markInvoicePaid(
  state: InvoiceLifecycleState,
  input: {
    paidAt: string;
    paidAmountCents: number;
    invoiceTotalCents: number;
    paidSource: string;
  },
): InvoiceLifecycleResult {
  if (state.documentStatus === "void" || state.documentStatus === "superseded") {
    return fail(state, "A void or superseded invoice cannot be marked paid.");
  }
  if (state.documentStatus === "credited") return fail(state, "A credited invoice cannot be marked paid.");
  if (state.documentStatus !== "issued") return fail(state, "Issue the invoice before marking it paid.");
  if (state.paymentStatus === "written_off") return fail(state, "A written-off invoice cannot be marked paid.");
  if (!Number.isInteger(input.paidAmountCents) || input.paidAmountCents <= 0) {
    return fail(state, "Paid amount must be a positive number of cents.");
  }
  if (!Number.isInteger(input.invoiceTotalCents) || input.invoiceTotalCents <= 0) {
    return fail(state, "Invoice total must be a positive number of cents.");
  }
  const source = input.paidSource.trim();
  if (!source) return fail(state, "A paid source is required.");
  const paidAt = input.paidAt.trim();
  if (!paidAt) return fail(state, "A paid date is required.");

  const nextPayment: PaymentStatus = input.paidAmountCents >= input.invoiceTotalCents ? "paid" : "part_paid";
  if (
    state.paymentStatus === nextPayment
    && state.paidAmountCents === input.paidAmountCents
    && state.paidSource === source
    && state.paidAt === paidAt
  ) {
    return ok(state, true);
  }
  if (state.paymentStatus === "paid" && nextPayment === "paid" && state.paidAmountCents === input.paidAmountCents) {
    return ok({ ...state, paidAt, paidSource: source }, true);
  }
  if (state.paymentStatus === "paid" && nextPayment !== "paid") {
    return fail(state, "This invoice is already paid.");
  }
  return ok({
    ...state,
    paymentStatus: nextPayment,
    paidAt,
    paidAmountCents: input.paidAmountCents,
    paidSource: source,
  });
}

function readyStatus(invoiceType: string): string {
  if (invoiceType === "deposit") return "Ready to send (Deposit)_Webhook";
  if (invoiceType === "stage1") return "Ready ro send (Stage 1)";
  if (invoiceType === "stage2") return "Ready to send (Stage 2)";
  return "Ready to send (Final)";
}

/**
 * Legacy Notion/status projection for views that still read platform.invoices.status.
 * Delivery and payment stay independent; this only derives the old combined label.
 */
export function legacyInvoiceStatusProjection(state: InvoiceLifecycleState, invoiceType: string): string {
  if (state.paymentStatus === "written_off") return "Bad Debt";
  if (state.documentStatus === "draft") {
    return state.deliveryStatus === "queued_undo" ? "Draft Send" : "Draft";
  }
  if (state.paymentStatus === "paid") return notionPaidStatus(invoiceType);
  if (state.deliveryStatus === "sent" || state.deliveryStatus === "delivery_unknown") {
    return notionSentInvoiceStatus(invoiceType);
  }
  if (state.deliveryStatus === "queued_undo") return readyStatus(invoiceType);
  if (state.documentStatus === "issued") return readyStatus(invoiceType);
  return "Draft";
}

/** SQL fragment later writers can use. This foundation PR does not change live status writes. */
export const INVOICE_LIFECYCLE_COLUMNS_SQL = `
document_status, delivery_status, payment_status,
voided_at, void_reason, superseded_by_invoice_id, credit_note_ref,
paid_at, paid_amount_cents, paid_source
`.trim();
