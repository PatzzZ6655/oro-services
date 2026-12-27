import type { Query } from "@/lib/jobs/queries";
import {
  invoiceExcludedFromAutomatedChasing,
  mapLegacyInvoiceStatus,
} from "@/lib/platform/invoices/lifecycle-map";

export const INVOICE_LIFECYCLE_READ_FLAG = "INVOICE_LIFECYCLE_READ_ENABLED";

/** Strict true only. Unset, empty, false, TRUE, and every other value stay off. */
export function invoiceLifecycleReadEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[INVOICE_LIFECYCLE_READ_FLAG] === "true";
}

export type InvoiceReadRow = {
  notionId?: string;
  status: string | null;
  paidDate: string | null;
  documentStatus?: string | null;
  deliveryStatus?: string | null;
  paymentStatus?: string | null;
  reviewState?: string | null;
};

export type InvoiceReadView = {
  status: string;
  paidDate: string;
  source: "legacy" | "lifecycle";
  reviewState: string;
  chaseExcluded: boolean;
  documentStatus: string | null;
  deliveryStatus: string | null;
  paymentStatus: string | null;
};

/**
 * Read adapter. Flag off keeps the current legacy status/paid_date behaviour.
 * Pending review never treats 056 defaults as real draft/unpaid proof.
 */
export function readInvoiceLifecycleView(
  row: InvoiceReadRow,
  env: Record<string, string | undefined> = process.env,
): InvoiceReadView {
  const status = (row.status ?? "").trim();
  const paidDate = (row.paidDate ?? "").trim();
  const reviewState = (row.reviewState ?? "").trim();
  const chaseExcluded = invoiceExcludedFromAutomatedChasing({
    status: row.status,
    paidDate: row.paidDate,
    reviewState,
  });
  if (!invoiceLifecycleReadEnabled(env) || chaseExcluded || reviewState === "pending_manual_review") {
    return {
      status,
      paidDate,
      source: "legacy",
      reviewState,
      chaseExcluded,
      documentStatus: null,
      deliveryStatus: null,
      paymentStatus: null,
    };
  }
  const mapping = mapLegacyInvoiceStatus(row.status, row.paidDate);
  return {
    status,
    paidDate,
    source: "lifecycle",
    reviewState: reviewState || mapping.reviewState,
    chaseExcluded,
    documentStatus: row.documentStatus ?? mapping.documentStatus,
    deliveryStatus: row.deliveryStatus ?? mapping.deliveryStatus,
    paymentStatus: row.paymentStatus ?? mapping.paymentStatus,
  };
}

export type InvoiceReviewLoadResult =
  | { ok: true; reviewState: string }
  | { ok: false; reason: "query_error" | "missing_row" };

/**
 * Fail-closed review load for the A8 send path.
 * Query errors and missing rows are not treated as an allow.
 */
export async function loadInvoiceReviewState(query: Query, notionId: string): Promise<InvoiceReviewLoadResult> {
  try {
    const rows = await query<{ review_state: string | null }>(
      `SELECT review_state FROM platform.invoice_lifecycle_review
       WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')
       LIMIT 1`,
      [notionId],
    );
    const reviewState = rows[0]?.review_state?.trim() ?? "";
    if (!reviewState) return { ok: false, reason: "missing_row" };
    return { ok: true, reviewState };
  } catch {
    return { ok: false, reason: "query_error" };
  }
}

export function invoiceRowExcludedFromChasing(row: {
  notion_status?: string | null;
  notion_paid_date?: string | null;
  status?: string | null;
  paid_date?: string | null;
  review_state?: string | null;
  invoicePresent?: boolean;
}): boolean {
  return invoiceExcludedFromAutomatedChasing({
    status: row.notion_status ?? row.status,
    paidDate: row.notion_paid_date ?? row.paid_date,
    reviewState: row.review_state,
    invoicePresent: row.invoicePresent,
  });
}
