import type { Query } from "@/lib/jobs/queries";
import {
  invoiceExcludedFromAutomatedChasing,
  mapLegacyInvoiceStatus,
  type InvoiceReviewState,
} from "@/lib/platform/invoices/lifecycle-map";

export type InvoiceWriteSource =
  | "manual_status"
  | "manual_paid"
  | "native_sent"
  | "copy_platform"
  | "notion_sync";

export type InvoiceWriteDecision =
  | { action: "apply"; reason: string }
  | { action: "keep"; reason: string }
  | { action: "pending"; reason: string };

const SOURCE_PRIORITY: Record<InvoiceWriteSource, number> = {
  notion_sync: 10,
  copy_platform: 20,
  native_sent: 30,
  manual_paid: 40,
  manual_status: 40,
};

export type CurrentInvoiceLifecycle = {
  notionId: string;
  status: string | null;
  paidDate: string | null;
  amountExGst: string | number | null;
  documentStatus: string | null;
  deliveryStatus: string | null;
  paymentStatus: string | null;
  reviewState: InvoiceReviewState | null;
  legacyStatusSeen: string | null;
  lifecycleVersion: number;
  lastWriteSource: string | null;
  lastEventAt: string | null;
};

export type IncomingInvoiceWrite = {
  notionId: string;
  status: string | null;
  paidDate: string | null;
  amountExGst?: string | number | null;
  source: InvoiceWriteSource;
  eventAt?: string | null;
  expectedVersion?: number | null;
};

function sourcePriority(source: string | null | undefined): number {
  if (source && source in SOURCE_PRIORITY) return SOURCE_PRIORITY[source as InvoiceWriteSource];
  return 0;
}

function paidLike(status: string | null | undefined, paymentStatus: string | null | undefined): boolean {
  if (paymentStatus === "paid" || paymentStatus === "part_paid") return true;
  return /^paid\b/i.test((status ?? "").trim());
}

function eventTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Preserve a verified non-null amount when the incoming sync has no trusted amount. */
export function preserveVerifiedAmount(
  existing: string | number | null | undefined,
  incoming: string | number | null | undefined,
): string | number | null {
  if (incoming === null || incoming === undefined || incoming === "") {
    return existing ?? null;
  }
  return incoming;
}

/** A2 never invents an amount. NULL stays NULL and is never coerced to 0. */
export function assertAmountNotInvented(value: string | number | null | undefined): string | number | null {
  if (value === null || value === undefined || value === "") return null;
  return value;
}

export function decideInvoiceLifecycleWrite(
  current: CurrentInvoiceLifecycle | null,
  incoming: IncomingInvoiceWrite,
): InvoiceWriteDecision {
  const mapping = mapLegacyInvoiceStatus(incoming.status, incoming.paidDate);
  if (!current) {
    return mapping.reviewState === "pending_manual_review"
      ? { action: "pending", reason: mapping.mappingRule }
      : { action: "apply", reason: "insert" };
  }

  const incomingAt = eventTime(incoming.eventAt);
  const currentAt = eventTime(current.lastEventAt);
  if (incomingAt !== null && currentAt !== null && incomingAt < currentAt) {
    return { action: "keep", reason: "stale_event" };
  }

  if (
    incoming.expectedVersion != null
    && current.lifecycleVersion > 0
    && incoming.expectedVersion !== current.lifecycleVersion
  ) {
    return { action: "keep", reason: "version_conflict" };
  }

  if (current.reviewState === "manually_adjudicated") {
    if ((incoming.status ?? "") === (current.legacyStatusSeen ?? current.status ?? "") && incoming.source === "notion_sync") {
      return { action: "keep", reason: "manual_adjudication_unchanged" };
    }
    if (sourcePriority(incoming.source) < SOURCE_PRIORITY.manual_status && incoming.source === "notion_sync") {
      if (paidLike(current.status, current.paymentStatus) && !paidLike(incoming.status, mapping.paymentStatus)) {
        return { action: "keep", reason: "manual_paid_protected" };
      }
    }
  }

  if (
    incoming.source === "notion_sync"
    && paidLike(current.status, current.paymentStatus)
    && !paidLike(incoming.status, mapping.paymentStatus)
  ) {
    return { action: "keep", reason: "stale_sync_cannot_unpay" };
  }

  if (
    incoming.source === "notion_sync"
    && sourcePriority(incoming.source) < sourcePriority(current.lastWriteSource)
    && (incoming.status ?? "") !== (current.status ?? "")
    && paidLike(current.status, current.paymentStatus)
  ) {
    return { action: "keep", reason: "lower_priority_sync" };
  }

  if (mapping.reviewState === "pending_manual_review") {
    if ((incoming.status ?? "") === (current.status ?? "") && current.reviewState === "pending_manual_review") {
      return { action: "keep", reason: "pending_unchanged" };
    }
    return { action: "pending", reason: mapping.mappingRule };
  }

  return { action: "apply", reason: mapping.mappingRule };
}

export async function invoiceLifecycleWriteReady(query: Query): Promise<boolean> {
  try {
    await query(`SELECT document_status, delivery_status, payment_status, paid_at FROM platform.invoices WHERE false`);
    await query(`SELECT review_state, lifecycle_version, legacy_status_seen FROM platform.invoice_lifecycle_review WHERE false`);
    return true;
  } catch {
    return false;
  }
}

export async function loadCurrentInvoiceLifecycle(query: Query, notionId: string): Promise<CurrentInvoiceLifecycle | null> {
  const rows = await query<{
    notion_id: string;
    status: string | null;
    paid_date: string | null;
    amount_ex_gst: string | number | null;
    document_status: string | null;
    delivery_status: string | null;
    payment_status: string | null;
    review_state: InvoiceReviewState | null;
    legacy_status_seen: string | null;
    lifecycle_version: number | null;
    last_write_source: string | null;
    last_event_at: string | Date | null;
  }>(
    `SELECT i.notion_id, i.status, i.paid_date, i.amount_ex_gst,
            i.document_status, i.delivery_status, i.payment_status,
            r.review_state, r.legacy_status_seen, r.lifecycle_version, r.last_write_source, r.last_event_at
     FROM platform.invoices i
     LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
     WHERE i.notion_id = $1 OR replace(i.notion_id, '-', '') = replace($1, '-', '')
     LIMIT 1`,
    [notionId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    notionId: row.notion_id,
    status: row.status,
    paidDate: row.paid_date,
    amountExGst: row.amount_ex_gst,
    documentStatus: row.document_status,
    deliveryStatus: row.delivery_status,
    paymentStatus: row.payment_status,
    reviewState: row.review_state,
    legacyStatusSeen: row.legacy_status_seen,
    lifecycleVersion: row.lifecycle_version ?? 0,
    lastWriteSource: row.last_write_source,
    lastEventAt: row.last_event_at ? String(row.last_event_at) : null,
  };
}

export async function syncInvoiceLifecycleAfterWrite(input: {
  query: Query;
  notionId: string;
  business?: string;
  status: string | null;
  paidDate: string | null;
  source: InvoiceWriteSource;
  eventAt?: string | null;
  expectedVersion?: number | null;
}): Promise<InvoiceWriteDecision> {
  if (!(await invoiceLifecycleWriteReady(input.query))) {
    return { action: "apply", reason: "legacy_schema" };
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await loadCurrentInvoiceLifecycle(input.query, input.notionId);
    const decision = decideInvoiceLifecycleWrite(current, {
      notionId: input.notionId,
      status: input.status,
      paidDate: input.paidDate,
      source: input.source,
      eventAt: input.eventAt,
      expectedVersion: attempt === 0 ? input.expectedVersion : current?.lifecycleVersion,
    });
    if (decision.action === "keep" && decision.reason === "version_conflict") continue;
    if (decision.action === "keep") {
      if (current) {
        await input.query(
          `UPDATE platform.invoices SET status = $2, paid_date = $3 WHERE notion_id = $1`,
          [current.notionId, current.status, current.paidDate],
        );
      }
      return decision;
    }

    const mapping = mapLegacyInvoiceStatus(input.status, input.paidDate);
    const nextVersion = (current?.lifecycleVersion ?? 0) + 1;
    const reviewState = decision.action === "pending" ? "pending_manual_review" : mapping.reviewState;
    if (mapping.applyLifecycleColumns && decision.action === "apply") {
      await input.query(
        `UPDATE platform.invoices
         SET document_status = $2, delivery_status = $3, payment_status = $4, paid_at = NULL
         WHERE notion_id = $1`,
        [current?.notionId ?? input.notionId, mapping.documentStatus, mapping.deliveryStatus, mapping.paymentStatus],
      );
    } else {
      await input.query(
        `UPDATE platform.invoices SET paid_at = NULL WHERE notion_id = $1`,
        [current?.notionId ?? input.notionId],
      );
    }

    const updated = await input.query<{ notion_id: string }>(
      `INSERT INTO platform.invoice_lifecycle_review (
         notion_id, review_state, lifecycle_version, legacy_status_seen, last_write_source, last_event_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()), now())
       ON CONFLICT (notion_id) DO UPDATE SET
         review_state = EXCLUDED.review_state,
         lifecycle_version = EXCLUDED.lifecycle_version,
         legacy_status_seen = EXCLUDED.legacy_status_seen,
         last_write_source = EXCLUDED.last_write_source,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = now()
       WHERE platform.invoice_lifecycle_review.lifecycle_version = $7
          OR $7 = 0
       RETURNING notion_id`,
      [
        current?.notionId ?? input.notionId,
        reviewState,
        nextVersion,
        input.status,
        input.source,
        input.eventAt ?? null,
        current?.lifecycleVersion ?? 0,
      ],
    );
    if (updated.length === 0 && current) continue;

    await input.query(
      `INSERT INTO platform.invoice_lifecycle_backfill_audit (
         notion_id, business, legacy_status, legacy_paid_date,
         document_status, delivery_status, payment_status,
         review_state, mapping_rule, paid_date_precision, batch_id, write_source, lifecycle_version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        current?.notionId ?? input.notionId,
        input.business ?? "",
        input.status,
        input.paidDate,
        mapping.applyLifecycleColumns ? mapping.documentStatus : (current?.documentStatus ?? "draft"),
        mapping.applyLifecycleColumns ? mapping.deliveryStatus : (current?.deliveryStatus ?? "not_sent"),
        mapping.applyLifecycleColumns ? mapping.paymentStatus : (current?.paymentStatus ?? "unpaid"),
        reviewState,
        decision.reason,
        mapping.paidDatePrecision,
        `dual-write:${input.source}`,
        input.source,
        nextVersion,
      ],
    );
    return decision;
  }

  return { action: "keep", reason: "version_conflict" };
}

export async function invoiceReminderMarkAllowed(query: Query, notionId: string): Promise<boolean> {
  try {
    const rows = await query<{ status: string | null; paid_date: string | null; review_state: string | null }>(
      `SELECT i.status, i.paid_date, r.review_state
       FROM platform.invoices i
       LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
       WHERE i.notion_id = $1 OR replace(i.notion_id, '-', '') = replace($1, '-', '')
       LIMIT 1`,
      [notionId],
    );
    const row = rows[0];
    if (!row) return true;
    return !invoiceExcludedFromAutomatedChasing({
      status: row.status,
      paidDate: row.paid_date,
      reviewState: row.review_state,
    });
  } catch {
    try {
      const rows = await query<{ status: string | null; paid_date: string | null }>(
        `SELECT status, paid_date FROM platform.invoices
         WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')
         LIMIT 1`,
        [notionId],
      );
      const row = rows[0];
      if (!row) return true;
      return !invoiceExcludedFromAutomatedChasing({ status: row.status, paidDate: row.paid_date });
    } catch {
      return true;
    }
  }
}
