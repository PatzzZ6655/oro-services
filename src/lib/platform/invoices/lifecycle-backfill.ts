import type { Query } from "@/lib/jobs/queries";
import { mapLegacyInvoiceStatus, type InvoiceReviewState } from "@/lib/platform/invoices/lifecycle-map";

export const INVOICE_LIFECYCLE_BACKFILL_BATCH = "065_invoice_lifecycle_backfill";

export type InvoiceBackfillSourceRow = {
  notionId: string;
  business: string;
  status: string | null;
  paidDate: string | null;
  amountExGst: string | number | null;
  documentStatus?: string | null;
  deliveryStatus?: string | null;
  paymentStatus?: string | null;
  paidAt?: string | null;
  reviewState?: InvoiceReviewState | null;
  legacyStatusSeen?: string | null;
  legacyPaidDateSeen?: string | null;
  lifecycleVersion?: number | null;
};

export type InvoiceBackfillPlanRow = {
  notionId: string;
  business: string;
  skip: boolean;
  skipReason: "" | "manually_adjudicated" | "already_current";
  reviewState: InvoiceReviewState;
  mappingRule: string;
  documentStatus: string;
  deliveryStatus: string;
  paymentStatus: string;
  applyLifecycleColumns: boolean;
  paidAt: string | null;
  paidDatePrecision: "date_only" | "none";
  legacyStatus: string | null;
  legacyPaidDate: string | null;
  amountExGst: string | number | null;
  lifecycleVersion: number;
};

export type InvoiceBackfillResult = {
  planned: number;
  applied: number;
  skipped: number;
  pending: number;
};

/** Plan an idempotent backfill. Legacy status, paid_date, and amount stay untouched. */
export function planInvoiceLifecycleBackfill(rows: InvoiceBackfillSourceRow[]): InvoiceBackfillPlanRow[] {
  return rows.map((row) => {
    const mapping = mapLegacyInvoiceStatus(row.status, row.paidDate);
    const version = row.lifecycleVersion && row.lifecycleVersion > 0 ? row.lifecycleVersion : 0;
    if (row.reviewState === "manually_adjudicated") {
      return planRow(row, mapping, true, "manually_adjudicated", version || 1);
    }
    if (row.reviewState && row.legacyStatusSeen === row.status && (row.legacyPaidDateSeen ?? null) === (row.paidDate ?? null)) {
      return planRow(row, mapping, true, "already_current", version || 1);
    }
    return planRow(row, mapping, false, "", version + 1);
  });
}

export async function applyInvoiceLifecycleBackfill(
  query: Query,
  batchId: string = INVOICE_LIFECYCLE_BACKFILL_BATCH,
): Promise<InvoiceBackfillResult> {
  const rows = await query<{
    notion_id: string;
    business: string;
    status: string | null;
    paid_date: string | null;
    amount_ex_gst: string | number | null;
    document_status: string | null;
    delivery_status: string | null;
    payment_status: string | null;
    paid_at: string | null;
    review_state: InvoiceReviewState | null;
    legacy_status_seen: string | null;
    lifecycle_version: number | null;
    legacy_paid_date_seen: string | null;
  }>(
    `SELECT i.notion_id, i.business, i.status, i.paid_date, i.amount_ex_gst,
            i.document_status, i.delivery_status, i.payment_status, i.paid_at,
            r.review_state, r.legacy_status_seen, r.legacy_paid_date_seen, r.lifecycle_version
     FROM platform.invoices i
     LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id`,
  );

  const plan = planInvoiceLifecycleBackfill(rows.map((row) => ({
    notionId: row.notion_id,
    business: row.business,
    status: row.status,
    paidDate: row.paid_date,
    amountExGst: row.amount_ex_gst,
    documentStatus: row.document_status,
    deliveryStatus: row.delivery_status,
    paymentStatus: row.payment_status,
    paidAt: row.paid_at,
    reviewState: row.review_state,
    legacyStatusSeen: row.legacy_status_seen,
    legacyPaidDateSeen: row.legacy_paid_date_seen,
    lifecycleVersion: row.lifecycle_version,
  })));

  let applied = 0;
  let skipped = 0;
  let pending = 0;

  for (const item of plan) {
    if (item.skip) {
      skipped += 1;
      if (item.reviewState === "pending_manual_review") pending += 1;
      continue;
    }
    if (item.applyLifecycleColumns) {
      await query(
        `UPDATE platform.invoices
         SET document_status = $2, delivery_status = $3, payment_status = $4
         WHERE notion_id = $1`,
        [item.notionId, item.documentStatus, item.deliveryStatus, item.paymentStatus],
      );
    }
    await query(
      `INSERT INTO platform.invoice_lifecycle_review (
         notion_id, review_state, lifecycle_version, legacy_status_seen, legacy_paid_date_seen, last_write_source, last_event_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, 'backfill', now(), now())
       ON CONFLICT (notion_id) DO UPDATE SET
         review_state = EXCLUDED.review_state,
         lifecycle_version = EXCLUDED.lifecycle_version,
         legacy_status_seen = EXCLUDED.legacy_status_seen,
         legacy_paid_date_seen = EXCLUDED.legacy_paid_date_seen,
         last_write_source = EXCLUDED.last_write_source,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = now()
       WHERE platform.invoice_lifecycle_review.review_state <> 'manually_adjudicated'`,
      [item.notionId, item.reviewState, item.lifecycleVersion, item.legacyStatus, item.legacyPaidDate],
    );
    await query(
      `INSERT INTO platform.invoice_lifecycle_backfill_audit (
         notion_id, business, legacy_status, legacy_paid_date, legacy_amount_ex_gst,
         document_status, delivery_status, payment_status,
         review_state, mapping_rule, paid_date_precision, batch_id, write_source, lifecycle_version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'backfill', $13)`,
      [
        item.notionId,
        item.business,
        item.legacyStatus,
        item.legacyPaidDate,
        item.amountExGst,
        item.documentStatus,
        item.deliveryStatus,
        item.paymentStatus,
        item.reviewState,
        item.mappingRule,
        item.paidDatePrecision,
        batchId,
        item.lifecycleVersion,
      ],
    );
    applied += 1;
    if (item.reviewState === "pending_manual_review") pending += 1;
  }

  return { planned: plan.length, applied, skipped, pending };
}

function planRow(
  row: InvoiceBackfillSourceRow,
  mapping: ReturnType<typeof mapLegacyInvoiceStatus>,
  skip: boolean,
  skipReason: InvoiceBackfillPlanRow["skipReason"],
  lifecycleVersion: number,
): InvoiceBackfillPlanRow {
  return {
    notionId: row.notionId,
    business: row.business,
    skip,
    skipReason,
    reviewState: row.reviewState === "manually_adjudicated" ? "manually_adjudicated" : mapping.reviewState,
    mappingRule: mapping.mappingRule,
    documentStatus: mapping.applyLifecycleColumns ? mapping.documentStatus : (row.documentStatus ?? "draft"),
    deliveryStatus: mapping.applyLifecycleColumns ? mapping.deliveryStatus : (row.deliveryStatus ?? "not_sent"),
    paymentStatus: mapping.applyLifecycleColumns ? mapping.paymentStatus : (row.paymentStatus ?? "unpaid"),
    applyLifecycleColumns: mapping.applyLifecycleColumns,
    paidAt: row.paidAt ?? null,
    paidDatePrecision: mapping.paidDatePrecision,
    legacyStatus: row.status,
    legacyPaidDate: row.paidDate,
    amountExGst: row.amountExGst,
    lifecycleVersion,
  };
}
