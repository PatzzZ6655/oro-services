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
  legacyWrite?: (resolvedNotionId: string) => Promise<void>;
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

function incomingPaidEvidence(status: string | null | undefined, paymentStatus: string | null | undefined, paidDate?: string | null): boolean {
  if (paymentStatus === "paid" || paymentStatus === "part_paid") return true;
  const trimmed = (status ?? "").trim();
  if (/^paid\b/i.test(trimmed)) return true;
  return Boolean((paidDate ?? "").trim()) && (trimmed === "" || /^paid\b/i.test(trimmed));
}

function normalizeInvoiceId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

async function loadInvoiceIdentityRows(query: Query, notionId: string, resolvedNotionId = notionId): Promise<{ notion_id: string; business: string | null }[]> {
  try {
    return await query<{ notion_id: string; business: string | null }>(
      `SELECT notion_id, business FROM platform.invoices
       WHERE notion_id = $1
          OR notion_id = $2
          OR replace(notion_id, '-', '') = replace($1, '-', '')
          OR replace(notion_id, '-', '') = replace($2, '-', '')`,
      [notionId, resolvedNotionId],
    );
  } catch {
    const rows = await query<{ notion_id: string; business: string | null }>(
      `SELECT notion_id, business FROM platform.invoices`,
    );
    const wanted = new Set([normalizeInvoiceId(notionId), normalizeInvoiceId(resolvedNotionId)]);
    return rows.filter((row) => wanted.has(normalizeInvoiceId(row.notion_id)));
  }
}

function invoiceLockKey(notionId: string): number {
  const normalized = normalizeInvoiceId(notionId);
  let hash = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    hash = Math.imul(hash, 31) + normalized.charCodeAt(index) | 0;
  }
  return hash;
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
    && !incomingPaidEvidence(incoming.status, mapping.paymentStatus, incoming.paidDate)
  ) {
    return { action: "keep", reason: "stale_sync_cannot_unpay" };
  }

  if (
    sendLike(incoming.source)
    && paidLike(current.status, current.paymentStatus, current.paidDate)
    && (incoming.status ?? "").trim() !== ""
    && !/^paid\b/i.test((incoming.status ?? "").trim())
    && (incoming.paidDate ?? "").trim() !== ""
  ) {
    return { action: "keep", reason: "contradictory_paid_date" };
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

  if (current.reviewState === "pending_manual_review" && sendLike(incoming.source)) {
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

const LIFECYCLE_TABLES = [
  "email_outbox",
  "invoice_lifecycle_backfill_audit",
  "invoice_lifecycle_review",
] as const;

const LIFECYCLE_COLUMNS: { table: string; column: string }[] = [
  { table: "invoices", column: "document_status" },
  { table: "invoices", column: "delivery_status" },
  { table: "invoices", column: "payment_status" },
  { table: "invoices", column: "voided_at" },
  { table: "invoices", column: "void_reason" },
  { table: "invoices", column: "superseded_by_invoice_id" },
  { table: "invoices", column: "credit_note_ref" },
  { table: "invoices", column: "paid_at" },
  { table: "invoices", column: "paid_amount_cents" },
  { table: "invoices", column: "paid_source" },
  { table: "email_outbox", column: "id" },
  { table: "email_outbox", column: "org_id" },
  { table: "email_outbox", column: "business" },
  { table: "email_outbox", column: "job_id" },
  { table: "email_outbox", column: "invoice_id" },
  { table: "email_outbox", column: "channel" },
  { table: "email_outbox", column: "idempotency_key" },
  { table: "email_outbox", column: "status" },
  { table: "email_outbox", column: "scheduled_send_at" },
  { table: "email_outbox", column: "canceled_at" },
  { table: "email_outbox", column: "claimed_at" },
  { table: "email_outbox", column: "claim_token" },
  { table: "email_outbox", column: "sent_at" },
  { table: "email_outbox", column: "smtp_message_id" },
  { table: "email_outbox", column: "reconciliation_ref" },
  { table: "email_outbox", column: "attempt_count" },
  { table: "email_outbox", column: "last_error" },
  { table: "email_outbox", column: "payload" },
  { table: "email_outbox", column: "created_at" },
  { table: "email_outbox", column: "updated_at" },
  { table: "invoice_lifecycle_backfill_audit", column: "id" },
  { table: "invoice_lifecycle_backfill_audit", column: "notion_id" },
  { table: "invoice_lifecycle_backfill_audit", column: "business" },
  { table: "invoice_lifecycle_backfill_audit", column: "legacy_status" },
  { table: "invoice_lifecycle_backfill_audit", column: "legacy_paid_date" },
  { table: "invoice_lifecycle_backfill_audit", column: "legacy_amount_ex_gst" },
  { table: "invoice_lifecycle_backfill_audit", column: "document_status" },
  { table: "invoice_lifecycle_backfill_audit", column: "delivery_status" },
  { table: "invoice_lifecycle_backfill_audit", column: "payment_status" },
  { table: "invoice_lifecycle_backfill_audit", column: "review_state" },
  { table: "invoice_lifecycle_backfill_audit", column: "mapping_rule" },
  { table: "invoice_lifecycle_backfill_audit", column: "paid_date_precision" },
  { table: "invoice_lifecycle_backfill_audit", column: "adjudicated_by" },
  { table: "invoice_lifecycle_backfill_audit", column: "adjudicated_at" },
  { table: "invoice_lifecycle_backfill_audit", column: "batch_id" },
  { table: "invoice_lifecycle_backfill_audit", column: "write_source" },
  { table: "invoice_lifecycle_backfill_audit", column: "lifecycle_version" },
  { table: "invoice_lifecycle_backfill_audit", column: "created_at" },
  { table: "invoice_lifecycle_review", column: "notion_id" },
  { table: "invoice_lifecycle_review", column: "review_state" },
  { table: "invoice_lifecycle_review", column: "lifecycle_version" },
  { table: "invoice_lifecycle_review", column: "legacy_status_seen" },
  { table: "invoice_lifecycle_review", column: "legacy_paid_date_seen" },
  { table: "invoice_lifecycle_review", column: "last_write_source" },
  { table: "invoice_lifecycle_review", column: "last_event_at" },
  { table: "invoice_lifecycle_review", column: "updated_at" },
];

const LIFECYCLE_FUNCTIONS = [
  "invoice_lifecycle_audit_reject_mutation",
  "invoice_valid_calendar_date",
  "write_invoice_lifecycle",
] as const;

async function catalogRows<T extends Record<string, unknown>>(query: Query, sql: string): Promise<T[] | null> {
  try {
    const rows = await query<T>(sql);
    if (!Array.isArray(rows)) return null;
    return rows;
  } catch {
    return null;
  }
}

export async function detectInvoiceSchemaCapability(query: Query): Promise<InvoiceSchemaCapability> {
  const tables = await catalogRows<{ table_name?: unknown }>(
    query,
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'platform'
       AND table_name IN ('email_outbox', 'invoice_lifecycle_backfill_audit', 'invoice_lifecycle_review')`,
  );
  const columns = await catalogRows<{ table_name?: unknown; column_name?: unknown }>(
    query,
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = 'platform'
       AND table_name IN ('invoices', 'email_outbox', 'invoice_lifecycle_backfill_audit', 'invoice_lifecycle_review')`,
  );
  const functions = await catalogRows<{ proname?: unknown }>(
    query,
    `SELECT p.proname
     FROM pg_catalog.pg_proc p
     JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'platform'
       AND p.proname IN ('invoice_lifecycle_audit_reject_mutation', 'invoice_valid_calendar_date', 'write_invoice_lifecycle')`,
  );
  if (!tables || !columns || !functions) return "partial_or_invalid";
  if (tables.some((row) => typeof row.table_name !== "string")) return "partial_or_invalid";
  if (columns.some((row) => typeof row.table_name !== "string" || typeof row.column_name !== "string")) return "partial_or_invalid";
  if (functions.some((row) => typeof row.proname !== "string")) return "partial_or_invalid";

  const tableNames = new Set(tables.map((row) => String(row.table_name)));
  const columnNames = new Set(columns.map((row) => `${row.table_name}.${row.column_name}`));
  const functionNames = new Set(functions.map((row) => String(row.proname)));

  const states: Array<"present" | "absent"> = [];
  for (const table of LIFECYCLE_TABLES) states.push(tableNames.has(table) ? "present" : "absent");
  for (const column of LIFECYCLE_COLUMNS) states.push(columnNames.has(`${column.table}.${column.column}`) ? "present" : "absent");
  for (const fn of LIFECYCLE_FUNCTIONS) states.push(functionNames.has(fn) ? "present" : "absent");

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
    const lockKey = invoiceLockKey(input.notionId);
    let locked = false;
    try {
      await input.query(`SELECT pg_advisory_lock($1)`, [lockKey]);
      locked = true;
    } catch {
      locked = false;
    }
    try {
      const existing = await loadInvoiceIdentityRows(input.query, input.notionId);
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
      const resolvedNotionId = existing[0]?.notion_id ?? input.notionId;
      await input.legacyWrite(resolvedNotionId);
      const owned = await loadInvoiceIdentityRows(input.query, input.notionId, resolvedNotionId);
      if (owned.length !== 1) {
        return {
          ok: false,
          action: "keep",
          reason: owned.length === 0 ? "invoice_not_found" : "entity_conflict",
          notionId: input.notionId,
          lifecycleVersion: 0,
          schema: "legacy",
        };
      }
      if (input.business && owned[0]?.business && owned[0].business !== input.business) {
        return {
          ok: false,
          action: "keep",
          reason: "entity_conflict",
          notionId: owned[0].notion_id,
          lifecycleVersion: 0,
          schema: "legacy",
        };
      }
      return {
        ok: true,
        action: "apply",
        reason: "legacy_schema",
        notionId: owned[0]?.notion_id ?? resolvedNotionId,
        lifecycleVersion: 0,
        schema: "legacy",
      };
    } finally {
      if (locked) await input.query(`SELECT pg_advisory_unlock($1)`, [lockKey]).catch(() => undefined);
    }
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
