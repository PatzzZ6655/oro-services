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

  if (current.reviewState === "pending_manual_review" && lowTrust(incoming.source)) {
    return { action: "keep", reason: "pending_protected" };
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

export type InvoiceSchemaCapability = "full_lifecycle" | "clean_legacy" | "partial_or_invalid";

async function probeSchemaObject(query: Query, sql: string, emptyRequired = false): Promise<"present" | "absent" | "invalid"> {
  try {
    const rows = await query(sql);
    if (emptyRequired && rows.length !== 0) return "invalid";
    if (!emptyRequired && rows.length === 0) return "absent";
    return "present";
  } catch (error) {
    if (isMissingLifecycleSchemaError(error)) return "absent";
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (/pg_proc|does not exist|pg-mem/i.test(message)) return "absent";
    return "invalid";
  }
}

export async function detectInvoiceSchemaCapability(query: Query): Promise<InvoiceSchemaCapability> {
  const columns = await probeSchemaObject(
    query,
    `SELECT document_status, delivery_status, payment_status, paid_at FROM platform.invoices WHERE false`,
    true,
  );
  const review = await probeSchemaObject(query, `SELECT review_state FROM platform.invoice_lifecycle_review WHERE false`, true);
  const audit = await probeSchemaObject(query, `SELECT notion_id FROM platform.invoice_lifecycle_backfill_audit WHERE false`, true);
  const outbox = await probeSchemaObject(query, `SELECT id FROM platform.email_outbox WHERE false`, true);
  const writer = await probeSchemaObject(
    query,
    `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'platform' AND p.proname = 'write_invoice_lifecycle'`,
  );
  const states = [columns, review, audit, outbox, writer];
  if (states.includes("invalid")) return "partial_or_invalid";
  if (states.every((state) => state === "present")) return "full_lifecycle";
  if (states.every((state) => state === "absent")) return "clean_legacy";
  return "partial_or_invalid";
}

export async function invoiceLifecycleWriteReady(query: Query): Promise<boolean> {
  return (await detectInvoiceSchemaCapability(query)) === "full_lifecycle";
}

export async function writeInvoiceWithLifecycle(input: InvoiceLifecycleWriteInput): Promise<InvoiceWriteResult> {
  const capability = await detectInvoiceSchemaCapability(input.query);
  if (capability === "partial_or_invalid") {
    throw Object.assign(new Error("partial invoice lifecycle schema"), { code: "A2_PARTIAL_SCHEMA" });
  }

  if (capability === "clean_legacy") {
    if (!input.legacyWrite) {
      throw new Error("Legacy invoice write is required when lifecycle schema is absent.");
    }
    const existing = await input.query<{ notion_id: string; business: string | null }>(
      `SELECT notion_id, business FROM platform.invoices WHERE notion_id = $1`,
      [input.notionId],
    );
    if (existing.length === 0) {
      const normalized = await input.query<{ notion_id: string; business: string | null }>(
        `SELECT notion_id, business FROM platform.invoices`,
      ).catch(() => []);
      const match = normalized.filter((row) => row.notion_id.replace(/-/g, "") === input.notionId.replace(/-/g, ""));
      existing.push(...match);
    }
    if (existing.length > 1) {
      return {
        ok: false,
        action: "keep",
        reason: "entity_conflict",
        notionId: input.notionId,
        lifecycleVersion: 0,
        schema: "legacy",
      };
    }
    if (existing[0] && input.business && existing[0].business && existing[0].business !== input.business) {
      return {
        ok: false,
        action: "keep",
        reason: "entity_conflict",
        notionId: existing[0].notion_id,
        lifecycleVersion: 0,
        schema: "legacy",
      };
    }
    if (input.mode === "status_only" && existing.length === 0) {
      return {
        ok: false,
        action: "keep",
        reason: "invoice_not_found",
        notionId: input.notionId,
        lifecycleVersion: 0,
        schema: "legacy",
      };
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

function invoiceIdentitySql(alias = ""): string {
  const prefix = alias ? `${alias}.` : "";
  return `${prefix}business = $1
    AND ($2::text IS NULL OR ${prefix}notion_id = $2 OR replace(${prefix}notion_id, '-', '') = replace($2, '-', ''))
    AND ($3::text IS NULL OR replace(coalesce(${prefix}invoice_number, ''), ' ', '') = replace($3, ' ', ''))`;
}

export async function invoiceChaseStillAllowed(query: Query, input: {
  business: string;
  notionId?: string;
  number?: string;
  unmatchedOk?: boolean;
}): Promise<boolean> {
  if (!input.business || (!input.notionId && !input.number)) return false;
  let capability: InvoiceSchemaCapability;
  try {
    capability = await detectInvoiceSchemaCapability(query);
  } catch {
    return false;
  }
  if (capability === "partial_or_invalid") return false;
  try {
    if (capability === "full_lifecycle") {
      const rows = await query<{
        notion_id: string;
        status: string | null;
        paid_date: string | null;
        payment_status: string | null;
        review_state: string | null;
      }>(
        `SELECT i.notion_id, i.status, i.paid_date, i.payment_status, r.review_state
         FROM platform.invoices i
         LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
         WHERE ${invoiceIdentitySql("i")}`,
        [input.business, input.notionId ?? null, input.number ?? null],
      );
      if (rows.length === 0) return input.unmatchedOk === true;
      if (rows.length !== 1) return false;
      const row = rows[0];
      if (!row?.review_state) return false;
      if (paidLike(row.status, row.payment_status, row.paid_date)) return false;
      return !invoiceExcludedFromAutomatedChasing({
        status: row.status,
        paidDate: row.paid_date,
        reviewState: row.review_state,
        invoicePresent: true,
      });
    }
    const rows = await query<{ status: string | null; paid_date: string | null }>(
      `SELECT status, paid_date FROM platform.invoices WHERE ${invoiceIdentitySql()}`,
      [input.business, input.notionId ?? null, input.number ?? null],
    );
    if (rows.length === 0) return input.unmatchedOk === true;
    if (rows.length !== 1) return false;
    const row = rows[0];
    if (paidLike(row?.status, null, row?.paid_date)) return false;
    return !invoiceExcludedFromAutomatedChasing({
      status: row?.status,
      paidDate: row?.paid_date,
      invoicePresent: true,
    });
  } catch {
    return false;
  }
}

export async function invoiceReminderMarkAllowed(query: Query, notionId: string, business?: string): Promise<boolean> {
  if (!business) return false;
  return invoiceChaseStillAllowed(query, { business, notionId });
}
