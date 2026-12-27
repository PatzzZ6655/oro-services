import type { Query } from "@/lib/jobs/queries";
import {
  invoiceExcludedFromAutomatedChasing,
  mapLegacyInvoiceStatus,
  type InvoiceReviewState,
} from "@/lib/platform/invoices/lifecycle-map";

export type InvoiceWriteSource =
  | "manual_status"
  | "manual_paid"
  | "manual_adjudication"
  | "native_sent"
  | "copy_platform"
  | "notion_sync";

export type InvoiceWriteDecision =
  | { action: "apply"; reason: string }
  | { action: "keep"; reason: string }
  | { action: "pending"; reason: string };

export type InvoiceWriteResult = InvoiceWriteDecision & {
  ok: boolean;
  notionId: string;
  lifecycleVersion: number;
  schema: "lifecycle" | "legacy";
};

const SOURCE_PRIORITY: Record<InvoiceWriteSource, number> = {
  notion_sync: 10,
  copy_platform: 20,
  native_sent: 30,
  manual_paid: 40,
  manual_status: 40,
  manual_adjudication: 50,
};

export type CurrentInvoiceLifecycle = {
  notionId: string;
  business?: string | null;
  status: string | null;
  paidDate: string | null;
  amountExGst: string | number | null;
  documentStatus: string | null;
  deliveryStatus: string | null;
  paymentStatus: string | null;
  paidAt?: string | null;
  reviewState: InvoiceReviewState | null;
  legacyStatusSeen: string | null;
  legacyPaidDateSeen?: string | null;
  lifecycleVersion: number;
  lastWriteSource: string | null;
  lastEventAt: string | null;
};

export type IncomingInvoiceWrite = {
  notionId: string;
  business?: string | null;
  status: string | null;
  paidDate: string | null;
  amountExGst?: string | number | null;
  source: InvoiceWriteSource | string;
  eventAt?: string | null;
  expectedVersion?: number | null;
};

export type InvoiceLifecycleWriteInput = IncomingInvoiceWrite & {
  query: Query;
  invoiceNumber?: string | null;
  jobId?: string | null;
  propertyId?: string | null;
  customerId?: string | null;
  invoiceType?: string | null;
  issueDate?: string | null;
  reminderSend?: boolean;
  pmEmail?: string | null;
  createdAt?: string | null;
  mode?: "upsert" | "status_only";
  legacyWrite?: () => Promise<void>;
};

function sourcePriority(source: string | null | undefined): number {
  if (source && source in SOURCE_PRIORITY) return SOURCE_PRIORITY[source as InvoiceWriteSource];
  return 0;
}

function paidLike(status: string | null | undefined, paymentStatus: string | null | undefined, paidDate?: string | null): boolean {
  if (paymentStatus === "paid" || paymentStatus === "part_paid") return true;
  if ((paidDate ?? "").trim()) return true;
  return /^paid\b/i.test((status ?? "").trim());
}

function eventTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function lowTrust(source: string | null | undefined): boolean {
  return source === "notion_sync" || source === "copy_platform";
}

function sendLike(source: string | null | undefined): boolean {
  return lowTrust(source) || source === "native_sent";
}

export function pgErrorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

export function isMissingLifecycleSchemaError(error: unknown): boolean {
  const code = pgErrorCode(error);
  if (code === "42P01" || code === "42703" || code === "42883") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /does not exist/i.test(message) && /(document_status|invoice_lifecycle_review|write_invoice_lifecycle|legacy_paid_date_seen)/i.test(message);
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

  if (current.business && incoming.business && current.business !== incoming.business) {
    return { action: "keep", reason: "entity_conflict" };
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

  if (sourcePriority(incoming.source) === 0) {
    return { action: "keep", reason: "untrusted_source" };
  }

  if (current.reviewState === "manually_adjudicated" && sendLike(incoming.source)) {
    return { action: "keep", reason: "manual_adjudication_protected" };
  }

  if (
    sendLike(incoming.source)
    && paidLike(current.status, current.paymentStatus, current.paidDate)
    && !paidLike(incoming.status, mapping.paymentStatus, incoming.paidDate)
  ) {
    return { action: "keep", reason: "stale_sync_cannot_unpay" };
  }

  if (
    sendLike(incoming.source)
    && paidLike(current.status, current.paymentStatus, current.paidDate)
    && (incoming.paidDate ?? "") === ""
    && (current.paidDate ?? "") !== ""
  ) {
    return { action: "keep", reason: "stale_sync_cannot_clear_paid_date" };
  }

  if (
    sendLike(incoming.source)
    && sourcePriority(incoming.source) < sourcePriority(current.lastWriteSource)
  ) {
    return { action: "keep", reason: "lower_priority_sync" };
  }

  if (mapping.reviewState === "pending_manual_review") {
    if (
      (incoming.status ?? "") === (current.status ?? "")
      && (incoming.paidDate ?? "") === (current.paidDate ?? "")
      && current.reviewState === "pending_manual_review"
    ) {
      return { action: "keep", reason: "pending_unchanged" };
    }
    return { action: "pending", reason: mapping.mappingRule };
  }

  return { action: "apply", reason: mapping.mappingRule };
}

export async function invoiceLifecycleWriteReady(query: Query): Promise<boolean> {
  try {
    const rows = await query(`SELECT document_status, delivery_status, payment_status, paid_at FROM platform.invoices WHERE false`);
    return rows.length === 0;
  } catch (error) {
    if (isMissingLifecycleSchemaError(error)) return false;
    throw error;
  }
}

export async function writeInvoiceWithLifecycle(input: InvoiceLifecycleWriteInput): Promise<InvoiceWriteResult> {
  const ready = await invoiceLifecycleWriteReady(input.query);

  if (!ready) {
    if (!input.legacyWrite) {
      throw new Error("Legacy invoice write is required when lifecycle schema is absent.");
    }
    await input.legacyWrite();
    return {
      ok: true,
      action: "apply",
      reason: "legacy_schema",
      notionId: input.notionId,
      lifecycleVersion: 0,
      schema: "legacy",
    };
  }

  const payload = {
    notion_id: input.notionId,
    business: input.business ?? null,
    status: input.status,
    paid_date: input.paidDate,
    amount_ex_gst: input.amountExGst ?? null,
    source: input.source,
    event_at: input.eventAt ?? null,
    expected_version: input.expectedVersion ?? null,
    invoice_number: input.invoiceNumber ?? null,
    job_id: input.jobId ?? null,
    property_id: input.propertyId ?? null,
    customer_id: input.customerId ?? null,
    invoice_type: input.invoiceType ?? null,
    issue_date: input.issueDate ?? null,
    reminder_send: input.reminderSend,
    pm_email: input.pmEmail ?? null,
    notion_created_at: input.createdAt ?? null,
    mode: input.mode ?? "upsert",
  };

  let rows: {
    action: "apply" | "keep" | "pending";
    reason: string;
    out_notion_id: string;
    out_lifecycle_version: number;
  }[] = [];
  try {
    rows = await input.query(
      `SELECT action, reason, out_notion_id, out_lifecycle_version FROM platform.write_invoice_lifecycle($1::jsonb)`,
      [JSON.stringify(payload)],
    );
  } catch (error) {
    if (isMissingLifecycleSchemaError(error) && pgErrorCode(error) !== "42P01" && pgErrorCode(error) !== "42703") {
      throw Object.assign(new Error("partial invoice lifecycle schema"), { code: "A2_PARTIAL_SCHEMA" });
    }
    throw error;
  }
  const row = rows[0];
  if (!row || (row.action !== "apply" && row.action !== "keep" && row.action !== "pending") || !row.out_notion_id) {
    throw new Error("Atomic invoice lifecycle write returned an anomalous result.");
  }
  return {
    ok: row.action !== "keep" || row.reason === "pending_unchanged",
    action: row.action,
    reason: row.reason,
    notionId: row.out_notion_id,
    lifecycleVersion: row.out_lifecycle_version,
    schema: "lifecycle",
  };
}

/** @deprecated Use writeInvoiceWithLifecycle so the decision happens before any legacy overwrite. */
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
  const result = await writeInvoiceWithLifecycle({
    ...input,
    mode: "status_only",
    legacyWrite: async () => undefined,
  });
  return { action: result.action, reason: result.reason };
}

export async function invoiceChaseStillAllowed(query: Query, input: {
  business: string;
  notionId?: string;
  number?: string;
  unmatchedOk?: boolean;
}): Promise<boolean> {
  try {
    const rows = await query<{
      notion_id: string;
      status: string | null;
      paid_date: string | null;
      review_state: string | null;
    }>(
      `SELECT i.notion_id, i.status, i.paid_date, r.review_state
       FROM platform.invoices i
       LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
       WHERE i.business = $1
         AND (
           ($2::text IS NOT NULL AND (i.notion_id = $2 OR replace(i.notion_id, '-', '') = replace($2, '-', '')))
           OR ($3::text IS NOT NULL AND replace(coalesce(i.invoice_number, ''), ' ', '') = replace($3, ' ', ''))
         )
       LIMIT 1`,
      [input.business, input.notionId ?? null, input.number ?? null],
    );
    const row = rows[0];
    if (!row) return input.unmatchedOk === true;
    if (paidLike(row.status, null, row.paid_date)) return false;
    return !invoiceExcludedFromAutomatedChasing({
      status: row.status,
      paidDate: row.paid_date,
      reviewState: row.review_state,
      invoicePresent: true,
    });
  } catch (error) {
    if (!isMissingLifecycleSchemaError(error)) return false;
    try {
      const rows = await query<{ status: string | null; paid_date: string | null }>(
        `SELECT status, paid_date FROM platform.invoices
         WHERE business = $1
           AND (
             ($2::text IS NOT NULL AND (notion_id = $2 OR replace(notion_id, '-', '') = replace($2, '-', '')))
             OR ($3::text IS NOT NULL AND replace(coalesce(invoice_number, ''), ' ', '') = replace($3, ' ', ''))
           )
         LIMIT 1`,
        [input.business, input.notionId ?? null, input.number ?? null],
      );
      const row = rows[0];
      if (!row) return input.unmatchedOk === true;
      if (paidLike(row.status, null, row.paid_date)) return false;
      return !invoiceExcludedFromAutomatedChasing({
        status: row.status,
        paidDate: row.paid_date,
        invoicePresent: true,
      });
    } catch {
      return false;
    }
  }
}

export async function invoiceReminderMarkAllowed(query: Query, notionId: string, business?: string): Promise<boolean> {
  try {
    const rows = await query<{
      notion_id: string;
      business: string | null;
      status: string | null;
      paid_date: string | null;
      review_state: string | null;
    }>(
      `SELECT i.notion_id, i.business, i.status, i.paid_date, r.review_state
       FROM platform.invoices i
       LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
       WHERE (i.notion_id = $1 OR replace(i.notion_id, '-', '') = replace($1, '-', ''))
         AND ($2::text IS NULL OR i.business = $2)
       LIMIT 1`,
      [notionId, business ?? null],
    );
    const row = rows[0];
    if (!row) return false;
    return !invoiceExcludedFromAutomatedChasing({
      status: row.status,
      paidDate: row.paid_date,
      reviewState: row.review_state,
      invoicePresent: true,
    });
  } catch (error) {
    if (!isMissingLifecycleSchemaError(error)) return false;
    try {
      const rows = await query<{ status: string | null; paid_date: string | null }>(
        `SELECT status, paid_date FROM platform.invoices
         WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')
         LIMIT 1`,
        [notionId],
      );
      const row = rows[0];
      if (!row) return false;
      return !invoiceExcludedFromAutomatedChasing({
        status: row.status,
        paidDate: row.paid_date,
        invoicePresent: true,
      });
    } catch {
      return false;
    }
  }
}
