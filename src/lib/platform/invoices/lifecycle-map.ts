import { emoroInvoiceStatuses, emporoInvoiceStatuses } from "@/lib/jobs-app/invoice-status";
import type { DeliveryStatus, DocumentStatus, PaymentStatus } from "@/lib/platform/invoices/lifecycle";

export const invoiceReviewStates = ["auto_mapped", "pending_manual_review", "manually_adjudicated"] as const;
export type InvoiceReviewState = (typeof invoiceReviewStates)[number];

export type PaidDatePrecision = "date_only" | "none";

export type LegacyDeliverySemantic =
  | "none"
  | "draft_label"
  | "draft_send_label"
  | "ready_label"
  | "legacy_sent_label"
  | "legacy_paid_label"
  | "overdue_label"
  | "written_off_label"
  | "unknown";

export type LegacyInvoiceMapping = {
  legacyStatus: string | null;
  reviewState: Exclude<InvoiceReviewState, "manually_adjudicated">;
  mappingRule: string;
  documentStatus: DocumentStatus;
  deliveryStatus: DeliveryStatus;
  paymentStatus: PaymentStatus;
  applyLifecycleColumns: boolean;
  paidAt: null;
  paidDatePrecision: PaidDatePrecision;
  chaseExcluded: boolean;
  providerDeliveryProven: false;
  outboxQueuedProven: false;
  legacyDeliverySemantic: LegacyDeliverySemantic;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isValidCalendarDate(value: string | null | undefined): boolean {
  const text = (value ?? "").trim();
  if (!DATE_ONLY.test(text)) return false;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const stamp = new Date(Date.UTC(year, month - 1, day));
  return stamp.getUTCFullYear() === year && stamp.getUTCMonth() === month - 1 && stamp.getUTCDate() === day;
}

const KNOWN_LEGACY_STATUSES = new Set<string>([
  ...emoroInvoiceStatuses,
  ...emporoInvoiceStatuses,
  "Sent",
  "Draft",
]);

function paidDatePrecision(paidDate: string | null | undefined): PaidDatePrecision {
  return isValidCalendarDate((paidDate ?? "").trim().slice(0, 10)) ? "date_only" : "none";
}

function pending(
  legacyStatus: string | null,
  mappingRule: string,
  paidDate: string | null | undefined,
  semantic: LegacyDeliverySemantic = "unknown",
): LegacyInvoiceMapping {
  return {
    legacyStatus,
    reviewState: "pending_manual_review",
    mappingRule,
    documentStatus: "draft",
    deliveryStatus: "not_sent",
    paymentStatus: "unpaid",
    applyLifecycleColumns: false,
    paidAt: null,
    paidDatePrecision: paidDatePrecision(paidDate),
    chaseExcluded: true,
    providerDeliveryProven: false,
    outboxQueuedProven: false,
    legacyDeliverySemantic: semantic,
  };
}

function mapped(
  legacyStatus: string,
  mappingRule: string,
  documentStatus: DocumentStatus,
  deliveryStatus: DeliveryStatus,
  paymentStatus: PaymentStatus,
  paidDate: string | null | undefined,
  semantic: LegacyDeliverySemantic,
): LegacyInvoiceMapping {
  return {
    legacyStatus,
    reviewState: "auto_mapped",
    mappingRule,
    documentStatus,
    deliveryStatus,
    paymentStatus,
    applyLifecycleColumns: true,
    paidAt: null,
    paidDatePrecision: paidDatePrecision(paidDate),
    chaseExcluded: false,
    providerDeliveryProven: false,
    outboxQueuedProven: false,
    legacyDeliverySemantic: semantic,
  };
}

export function isKnownLegacyInvoiceStatus(status: string | null | undefined): boolean {
  if (status == null) return false;
  return KNOWN_LEGACY_STATUSES.has(status.trim());
}

export function isDateOnlyPaidDate(paidDate: string | null | undefined): boolean {
  return isValidCalendarDate((paidDate ?? "").trim().slice(0, 10));
}

/**
 * Pure legacy-status mapper. Never fabricates paid_at for a date-only paid_date.
 * Draft Send and Ready labels keep their legacy meaning and are not outbox or provider proof.
 */
export function mapLegacyInvoiceStatus(
  status: string | null | undefined,
  paidDate: string | null | undefined = "",
): LegacyInvoiceMapping {
  if (status == null) return pending(null, "null_status", paidDate);
  const value = status.trim();
  if (!value) return pending(status, "empty_status", paidDate);

  if (value === "Draft") {
    return mapped(value, "draft", "draft", "not_sent", "unpaid", paidDate, "draft_label");
  }
  if (value === "Draft Send") {
    return mapped(value, "draft_send_legacy", "draft", "not_sent", "unpaid", paidDate, "draft_send_label");
  }
  if (
    value === "Ready to send (Deposit)_Webhook"
    || value === "Ready ro send (Stage 1)"
    || value === "Ready to send (Stage 2)"
    || value === "Ready to send (Final)"
  ) {
    return mapped(value, "ready_legacy", "issued", "not_sent", "unpaid", paidDate, "ready_label");
  }
  if (
    value === "Sent (Deposit Tax Invoice)"
    || value === "Send (Stage 1 Tax Invoice)"
    || value === "Send (Stage 2 Tax Invoice)"
    || value === "Sent (Final Tax Invoice)"
    || value === "Sent"
  ) {
    return mapped(value, value === "Sent" ? "bare_sent" : "legacy_sent", "issued", "sent", "unpaid", paidDate, "legacy_sent_label");
  }
  if (value === "Overdue") {
    return mapped(value, "overdue_legacy", "issued", "sent", "unpaid", paidDate, "overdue_label");
  }
  if (value === "Paid (Final)") {
    return mapped(value, "paid_final", "issued", "sent", "paid", paidDate, "legacy_paid_label");
  }
  if (value === "Paid (Deposit)_Webhook" || value === "Paid (Stage 1)" || value === "Paid (Stage 2)" || value === "Paid (Deposit)") {
    const rawDate = (paidDate ?? "").trim();
    if (rawDate && !isValidCalendarDate(rawDate.slice(0, 10))) {
      return pending(value, "invalid_paid_date", paidDate, "legacy_paid_label");
    }
    if (paidDatePrecision(paidDate) === "none") {
      return pending(value, "paid_without_paid_date", paidDate, "legacy_paid_label");
    }
    return mapped(value, "paid_with_date", "issued", "sent", "paid", paidDate, "legacy_paid_label");
  }
  if (value === "Bad Debt") {
    return mapped(value, "bad_debt", "issued", "sent", "written_off", paidDate, "written_off_label");
  }
  if (value === "Refund") return pending(value, "refund", paidDate);
  if (value === "Combined") return pending(value, "combined_unconfirmed", paidDate);
  return pending(value, "unknown_status", paidDate);
}

/** 056 defaults on a pending row are storage only and must not be treated as real lifecycle state. */
export function pendingReviewKeepsStorageDefaults(mapping: LegacyInvoiceMapping): boolean {
  return mapping.reviewState === "pending_manual_review" && mapping.applyLifecycleColumns === false;
}

export function invoiceExcludedFromAutomatedChasing(input: {
  status: string | null | undefined;
  paidDate?: string | null;
  reviewState?: string | null;
  invoicePresent?: boolean;
}): boolean {
  const review = (input.reviewState ?? "").trim();
  if (review === "pending_manual_review") return true;
  const status = (input.status ?? "").trim();
  if (!status) return input.invoicePresent === true;
  const mapping = mapLegacyInvoiceStatus(input.status, input.paidDate);
  if (mapping.reviewState === "pending_manual_review") return true;
  if (!isKnownLegacyInvoiceStatus(input.status)) return true;
  return mapping.chaseExcluded;
}
