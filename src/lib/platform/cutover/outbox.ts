import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { openN2Runtime,n2BackupHeld } from "./n2-runtime";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { backupSkipReason, type BackupSubject } from "@/lib/platform/cutover/skip";

export type OutboxKind = "job" | "contact" | "quote" | "invoice" | "visit" | "warranty" | "flourish";

export type OutboxRow = {
  id: string;
  kind: OutboxKind;
  business: string;
  notionId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  lastError: string;
  createdAt: string;
};

export async function ensureBackupSchema(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"backup"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/046_notion_backup_outbox.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (!statement.trim()) continue;
    if (/\bplatform\.price_index\b|\bplatform\.price_reference_stats\b/.test(statement)) continue;
    await query(statement);
  }
}

export async function openBackupQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

function asPayload(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" ? value as Record<string, unknown> : {};
}

export const backupAttemptLimit = 8;

export function backupKey(kind: OutboxKind, notionId: string, payload: Record<string, unknown>): string {
  return `${kind}:${notionId.replace(/-/g, "").toLowerCase()}:${JSON.stringify(payload)}`;
}

function stamp(value: string | Date | null | undefined): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  return typeof value === "string" ? value : "";
}

/** Creation time of the job this backup belongs to, when the caller did not pass it. */
async function backupCreatedAt(db: Query, kind: OutboxKind, notionId: string): Promise<string> {
  const id = notionId.trim();
  if (!id) return "";
  const job = await db<{ notion_created_at: string | Date | null }>(
    `SELECT notion_created_at FROM platform.jobs WHERE notion_id = $1 OR notion_id = $2 LIMIT 1`,
    [id, id.replace(/-/g, "")],
  ).catch(() => []);
  if (job[0]?.notion_created_at) return stamp(job[0].notion_created_at);
  const linked = kind === "contact"
    ? await db<{ notion_created_at: string | Date | null }>(
      `SELECT j.notion_created_at FROM platform.jobs j
       WHERE j.notion_id IN (
         SELECT job_id FROM platform.job_contacts WHERE contact_id = $1
         UNION
         SELECT job_id FROM platform.job_tenants WHERE id = $1
       )
       ORDER BY j.notion_created_at DESC NULLS LAST LIMIT 1`,
      [id],
    ).catch(() => [])
    : kind === "quote"
      ? await db<{ notion_created_at: string | Date | null }>(
        `SELECT j.notion_created_at FROM platform.quotes q JOIN platform.jobs j ON j.notion_id = q.job_id WHERE q.notion_id = $1 LIMIT 1`,
        [id],
      ).catch(() => [])
      : kind === "invoice"
        ? await db<{ notion_created_at: string | Date | null }>(
          `SELECT j.notion_created_at FROM platform.invoices i JOIN platform.jobs j ON j.notion_id = i.job_id WHERE i.notion_id = $1 LIMIT 1`,
          [id],
        ).catch(() => [])
        : kind === "visit"
          ? await db<{ notion_created_at: string | Date | null }>(
            `SELECT j.notion_created_at FROM platform.job_visits v JOIN platform.jobs j ON j.notion_id = v.job_id WHERE v.id = $1 LIMIT 1`,
            [id],
          ).catch(() => [])
          : kind === "flourish"
            ? await db<{ notion_created_at: string | Date | null }>(
              `SELECT j.notion_created_at FROM platform.flourish_quotes q JOIN platform.jobs j ON j.notion_id = q.job_id OR replace(j.notion_id, '-', '') = replace(q.job_id, '-', '') WHERE q.id::text = $1 LIMIT 1`,
              [id],
            ).catch(() => [])
            : [];
  return stamp(linked[0]?.notion_created_at);
}

/** Queue a Notion backup. A failure here must not fail the Neon write that called it. */
export async function enqueueNotionBackup(input: {
  kind: OutboxKind;
  business?: string;
  notionId: string;
  payload: Record<string, unknown>;
  subject?: BackupSubject;
  query?: Query | null;
  env?: object;
}): Promise<{ queued: boolean; skipped: string }> {
  try {
    if (neonOnlyOn(input.env ?? process.env)) return { queued: false, skipped: "neon-only" };
    const db = input.query === undefined ? await openBackupQuery() : input.query;
    if (!db || !input.notionId.trim()) return { queued: false, skipped: "no-database" };
    const n2=await openN2Runtime(db,input.env??process.env);
    if(n2&&await n2BackupHeld(n2,{kind:input.kind,notionId:input.notionId,business:input.business}))return {queued:false,skipped:"n2-authority-hold"};
    const subject = { ...(input.subject ?? {}) };
    let skip = backupSkipReason(subject, input.env ?? process.env);
    if (skip === "not-test-job" && !subject.createdAt) {
      const createdAt = await backupCreatedAt(db, input.kind, input.notionId);
      if (createdAt) {
        subject.createdAt = createdAt;
        skip = backupSkipReason(subject, input.env ?? process.env);
      }
    }
    if (skip) return { queued: false, skipped: skip };
    const payload = { ...input.payload };
    if (!(typeof payload.title === "string" && payload.title) && input.subject?.title) payload.title = input.subject.title;
    if (!(typeof payload.address === "string" && payload.address) && input.subject?.address) payload.address = input.subject.address;
    if (!(typeof payload.number === "string" && payload.number) && input.subject?.number) payload.number = input.subject.number;
    if (!(typeof payload.phone === "string" && payload.phone) && typeof input.subject?.phone === "string" && input.subject.phone) payload.phone = input.subject.phone;
    if (!(typeof payload.createdAt === "string" && payload.createdAt) && subject.createdAt) payload.createdAt = subject.createdAt;
    const comment = typeof payload.comment === "string" && payload.comment.trim();
    const key = comment
      ? backupKey(input.kind, input.notionId, payload)
      : `${backupKey(input.kind, input.notionId, payload)}:${crypto.randomUUID()}`;
    await db(
      `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'pending')
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [input.kind, input.business ?? "", input.notionId, key, JSON.stringify(payload)],
    );
    return { queued: true, skipped: "" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "backup queue failed";
    console.error("notion backup enqueue", message);
    return { queued: false, skipped: "enqueue-failed" };
  }
}

export async function listPendingBackups(query: Query, limit = 20): Promise<OutboxRow[]> {
  const rows = await query<{
    id: string;
    kind: OutboxKind;
    business: string;
    notion_id: string;
    idempotency_key: string;
    payload: unknown;
    status: string;
    attempts: number | string;
    last_error: string;
    created_at: string | Date;
  }>(
    `SELECT id::text AS id, kind, business, notion_id, idempotency_key, payload, status, attempts, last_error, created_at
     FROM platform.notion_backup_outbox
     WHERE status = 'pending' OR (status = 'failed' AND attempts < $2)
     ORDER BY created_at
     LIMIT $1`,
    [limit, backupAttemptLimit],
  );
  return rows.map(asOutboxRow);
}

function asOutboxRow(row: {
  id: string;
  kind: OutboxKind;
  business: string;
  notion_id: string;
  idempotency_key: string;
  payload: unknown;
  status: string;
  attempts: number | string;
  last_error: string;
  created_at: string | Date;
}): OutboxRow {
  return {
    id: row.id,
    kind: row.kind,
    business: row.business,
    notionId: row.notion_id,
    idempotencyKey: row.idempotency_key,
    payload: asPayload(row.payload),
    status: row.status,
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error ?? "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
  };
}

/** Failed rows that have stopped retrying. They stay failed so Notion drift remains visible. */
export async function listExhaustedBackups(query: Query): Promise<OutboxRow[]> {
  const rows = await query<{
    id: string;
    kind: OutboxKind;
    business: string;
    notion_id: string;
    idempotency_key: string;
    payload: unknown;
    status: string;
    attempts: number | string;
    last_error: string;
    created_at: string | Date;
  }>(
    `SELECT id::text AS id, kind, business, notion_id, idempotency_key, payload, status, attempts, last_error, created_at
     FROM platform.notion_backup_outbox
     WHERE status = 'failed' AND attempts >= $1
     ORDER BY created_at`,
    [backupAttemptLimit],
  );
  return rows.map(asOutboxRow);
}

function commentText(payload: Record<string, unknown>): string {
  return typeof payload.comment === "string" ? payload.comment.trim() : "";
}

function propertyNames(payload: Record<string, unknown>): string[] {
  const names = (value: unknown): string[] => {
    if (!value || typeof value !== "object") return [];
    return Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item != null)
      .map(([key]) => key);
  };
  const direct = names(payload.properties);
  if (direct.length > 0) return direct;
  const create = payload.create;
  if (create && typeof create === "object") return names((create as { properties?: unknown }).properties);
  return [];
}

/** Later rows for the same Notion record and kind, oldest first. */
export async function listLaterBackups(query: Query, row: OutboxRow): Promise<OutboxRow[]> {
  const rows = await query<{
    id: string;
    kind: OutboxKind;
    business: string;
    notion_id: string;
    idempotency_key: string;
    payload: unknown;
    status: string;
    attempts: number | string;
    last_error: string;
    created_at: string | Date;
  }>(
    `SELECT id::text AS id, kind, business, notion_id, idempotency_key, payload, status, attempts, last_error, created_at
     FROM platform.notion_backup_outbox
     WHERE notion_id = $1 AND kind = $2 AND id <> $3::uuid AND created_at > $4::timestamptz
     ORDER BY created_at`,
    [row.notionId, row.kind, row.id, row.createdAt],
  );
  return rows.map(asOutboxRow);
}

/**
 * True when a later backup replaces every property on this row.
 * Comments never replace property updates, and property updates never replace comments.
 */
export function backupCovers(older: OutboxRow, later: OutboxRow): boolean {
  if (older.kind !== later.kind || older.notionId !== later.notionId) return false;
  if (commentText(older.payload) || commentText(later.payload)) return false;
  if (older.payload.archive === true) return later.payload.archive === true;
  if (later.payload.archive === true) return false;
  const olderProps = propertyNames(older.payload);
  if (olderProps.length === 0) return false;
  const laterProps = new Set(propertyNames(later.payload));
  return olderProps.every((name) => laterProps.has(name));
}

/** A later row can replace an older failure only after it wrote, or while it can still be written. */
export function laterBackupCanReplace(later: OutboxRow, processable: boolean): boolean {
  if (later.status === "done") return true;
  if (later.status === "skipped") return false;
  if (later.status === "failed" && later.attempts >= backupAttemptLimit) return false;
  if (later.status !== "pending" && later.status !== "failed") return false;
  return processable;
}

export async function markBackup(query: Query, id: string, status: "done" | "skipped" | "failed", error = ""): Promise<void> {
  await query(
    `UPDATE platform.notion_backup_outbox
     SET status = $2,
         attempts = attempts + 1,
         last_error = $3,
         updated_at = now(),
         backed_up_at = CASE WHEN $2 = 'done' THEN now() ELSE backed_up_at END
     WHERE id = $1::uuid`,
    [id, status, error.slice(0, 500)],
  );
}

/** Put a stuck row back on the queue after the payload or Notion page mapping is repaired. */
export async function requeueBackup(query: Query, id: string): Promise<void> {
  await query(
    `UPDATE platform.notion_backup_outbox
     SET status = 'pending',
         attempts = 0,
         last_error = '',
         updated_at = now()
     WHERE id = $1::uuid`,
    [id],
  );
}

export async function listFailedBackups(query: Query): Promise<OutboxRow[]> {
  const rows = await query<{
    id: string;
    kind: OutboxKind;
    business: string;
    notion_id: string;
    idempotency_key: string;
    payload: unknown;
    status: string;
    attempts: number | string;
    last_error: string;
    created_at: string | Date;
  }>(
    `SELECT id::text AS id, kind, business, notion_id, idempotency_key, payload, status, attempts, last_error, created_at
     FROM platform.notion_backup_outbox
     WHERE status = 'failed'
     ORDER BY created_at`,
  );
  return rows.map(asOutboxRow);
}
