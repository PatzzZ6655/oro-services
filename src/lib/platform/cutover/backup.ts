import { openN2Runtime,n2BackupHeld } from "./n2-runtime";
import type { Query } from "@/lib/jobs/queries";
import { backupSkipReason } from "@/lib/platform/cutover/skip";
import { neonOnlyOn, notionBackupOn } from "@/lib/platform/cutover/flags";
import { backupAttemptLimit, backupCovers, laterBackupCanReplace, listExhaustedBackups, listFailedBackups, listLaterBackups, listPendingBackups, markBackup, requeueBackup, type OutboxRow } from "@/lib/platform/cutover/outbox";
import { ownDatabaseLocalId } from "@/lib/jobs-app/next-step";
import { notionPayloadHasIllegalDate, sanitizeNotionDateProperties } from "@/lib/platform/notion-date";

const notionVersion = "2025-09-03";

export type BackupPlan = {
  id: string;
  kind: string;
  notionId: string;
  action: "patch" | "skip";
  reason: string;
};

function propertiesOf(payload: Record<string, unknown>): Record<string, unknown> {
  const properties = payload.properties;
  if (!properties || typeof properties !== "object") return {};
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
    if (value == null) continue;
    next[key] = value;
  }
  return next;
}

export function planBackup(row: OutboxRow, env: object = process.env): BackupPlan {
  const payload = row.payload;
  const reason = backupSkipReason({
    title: typeof payload.title === "string" ? payload.title : "",
    address: typeof payload.address === "string" ? payload.address : "",
    number: typeof payload.number === "string" ? payload.number : "",
    phone: typeof payload.phone === "string" ? payload.phone : "",
    createdAt: typeof payload.createdAt === "string" ? payload.createdAt : "",
  }, env);
  if (reason) return { id: row.id, kind: row.kind, notionId: row.notionId, action: "skip", reason };
  if (!row.notionId.trim()) return { id: row.id, kind: row.kind, notionId: row.notionId, action: "skip", reason: "missing-id" };
  if (typeof payload.comment === "string" && payload.comment.trim()) {
    return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
  }
  const create = payload.create;
  if (create && typeof create === "object") {
    const rowCreate = create as { dataSourceId?: unknown; databaseId?: unknown };
    if (typeof rowCreate.dataSourceId === "string" || typeof rowCreate.databaseId === "string") {
      return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
    }
  }
  if (payload.archive === true) return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
  if (Object.keys(propertiesOf(payload)).length === 0) return { id: row.id, kind: row.kind, notionId: row.notionId, action: "skip", reason: "empty-patch" };
  return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
}

async function supersededByLaterBackup(query: Query, row: OutboxRow, env: object): Promise<boolean> {
  const later = await listLaterBackups(query, row);
  return later.some((item) => backupCovers(row, item) && laterBackupCanReplace(item, planBackup(item, env).action === "patch"));
}

async function commentNotion(notionId: string, comment: string, fetchImpl: typeof fetch, token: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await fetchImpl("https://api.notion.com/v1/comments", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ parent: { page_id: notionId }, rich_text: [{ type: "text", text: { content: comment.slice(0, 1900) } }] }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, error: `Notion comment failed (${response?.status ?? 0}).` };
  return { ok: true };
}

async function resolveRelationIds(query: Query, properties: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!value || typeof value !== "object" || !Array.isArray((value as { relation?: unknown }).relation)) {
      next[key] = value;
      continue;
    }
    const relation = (value as { relation: { id?: string }[] }).relation;
    const mapped = [];
    for (const item of relation) {
      const id = typeof item?.id === "string" ? item.id : "";
      const notionId = id ? await mappedNotionId(query, id) : "";
      if (notionId) mapped.push({ id: notionId });
      else if (id && !ownDatabaseLocalId(id)) mapped.push({ id });
    }
    next[key] = { relation: mapped };
  }
  return next;
}

function localIdForms(value: string): [string, string, string] {
  const trimmed = value.trim();
  const compact = trimmed.replace(/-/g, "").toLowerCase();
  const hyphenated = /^[0-9a-f]{32}$/.test(compact)
    ? `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
    : compact;
  return [trimmed, compact || trimmed, hyphenated || trimmed];
}

export async function mappedNotionId(query: Query, localId: string): Promise<string> {
  if (!localId.trim()) return "";
  const forms = localIdForms(localId);
  const note = await query<{ before_text: string }>(
    `SELECT before_text FROM platform.job_edits
     WHERE action = 'job-note' AND (id = $1 OR id = $2 OR id = $3)`,
    forms,
  ).catch(() => []);
  if (note[0]?.before_text?.trim()) return note[0].before_text.trim();
  const mapped = await query<{ before_text: string }>(
    `SELECT before_text FROM platform.job_edits
     WHERE action = 'notion-page-id'
       AND (job_id = $1 OR job_id = $2 OR job_id = $3 OR id = $4 OR id = $5 OR id = $6)
     ORDER BY at DESC LIMIT 1`,
    [...forms, `notion-page-id:${forms[0]}`, `notion-page-id:${forms[1]}`, `notion-page-id:${forms[2]}`],
  ).catch(() => []);
  return mapped[0]?.before_text?.trim() ?? "";
}

/** Notion page ids for own-database jobs, keyed by the local id without hyphens. */
export async function loadNotionPageMap(query: Query, localIds: readonly string[]): Promise<Map<string, string>> {
  const pages = new Map<string, string>();
  const wanted = new Set(localIds.map((id) => id.replace(/-/g, "").toLowerCase()).filter(Boolean));
  if (wanted.size === 0) return pages;
  const rows = await query<{ job_id: string; before_text: string }>(
    `SELECT job_id, before_text FROM platform.job_edits WHERE action = 'notion-page-id'`,
  ).catch(() => []);
  for (const row of rows) {
    const key = (row.job_id ?? "").replace(/-/g, "").toLowerCase();
    const page = (row.before_text ?? "").trim();
    if (key && page && wanted.has(key)) pages.set(key, page);
  }
  return pages;
}

async function rememberNotionId(query: Query, localId: string, notionId: string): Promise<void> {
  if (!localId.trim() || !notionId.trim()) return;
  await query(`UPDATE platform.job_edits SET before_text = $2 WHERE id = $1 AND action = 'job-note'`, [localId, notionId]).catch(() => undefined);
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, '', 'platform', 'notion-page-id', '', $3, $3)
     ON CONFLICT (id) DO UPDATE SET before_text = EXCLUDED.before_text, after_text = EXCLUDED.after_text`,
    [`notion-page-id:${localId}`, localId, notionId],
  ).catch(() => undefined);
}

async function createNotionPage(
  parent: { dataSourceId?: string; databaseId?: string },
  properties: Record<string, unknown>,
  fetchImpl: typeof fetch,
  token: string,
  query: Query,
  localId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (localId) {
    const existing = await mappedNotionId(query, localId);
    if (existing) return patchNotion(existing, properties, fetchImpl, token, false, query);
  }
  const bodyParent = parent.databaseId
    ? { database_id: parent.databaseId }
    : { type: "data_source_id", data_source_id: parent.dataSourceId ?? "" };
  const resolved = sanitizeNotionDateProperties(await resolveRelationIds(query, properties));
  const response = await fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ parent: bodyParent, properties: resolved }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, error: `Notion create failed (${response?.status ?? 0}).` };
  const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
  const notionId = typeof json?.id === "string" ? json.id : "";
  if (localId && notionId) await rememberNotionId(query, localId, notionId);
  return { ok: true };
}

async function patchNotion(notionId: string, properties: Record<string, unknown>, fetchImpl: typeof fetch, token: string, archive = false, query?: Query): Promise<{ ok: true } | { ok: false; error: string }> {
  const resolved = sanitizeNotionDateProperties(query && !archive ? await resolveRelationIds(query, properties) : properties);
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify(archive ? { archived: true } : { properties: resolved }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, error: `Notion patch failed (${response?.status ?? 0}).` };
  return { ok: true };
}

function exhaustedView(rows: OutboxRow[]): { id: string; notionId: string; attempts: number; lastError: string }[] {
  return rows.map((row) => ({
    id: row.id,
    notionId: row.notionId,
    attempts: row.attempts,
    lastError: row.lastError,
  }));
}

function isCreatePayload(payload: Record<string, unknown>): boolean {
  const create = payload.create;
  if (!create || typeof create !== "object") return false;
  const row = create as { dataSourceId?: unknown; databaseId?: unknown };
  return typeof row.dataSourceId === "string" || typeof row.databaseId === "string";
}

function missingNotionPage(error: string): boolean {
  return /\(404\)/.test(error);
}

async function retryableCreatePending(query: Query, notionId: string): Promise<boolean> {
  const rows = await query<{ payload: unknown; status: string; attempts: number | string }>(
    `SELECT payload, status, attempts FROM platform.notion_backup_outbox
     WHERE notion_id = $1 AND (status = 'pending' OR (status = 'failed' AND attempts < $2))`,
    [notionId, backupAttemptLimit],
  ).catch(() => []);
  return rows.some((row) => {
    const payload = row.payload && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {};
    if (typeof row.payload === "string") {
      try {
        return isCreatePayload(JSON.parse(row.payload) as Record<string, unknown>);
      } catch {
        return false;
      }
    }
    return isCreatePayload(payload);
  });
}

/** Native own-database ids have no Notion page until a create backup maps one. */
async function nativeRecordHasNoNotionPage(query: Query, row: OutboxRow): Promise<boolean> {
  if (isCreatePayload(row.payload)) return false;
  if (!ownDatabaseLocalId(row.notionId)) return false;
  if (await mappedNotionId(query, row.notionId)) return false;
  if (await retryableCreatePending(query, row.notionId)) return false;
  return true;
}

/** Repair exhausted rows the worker can now write, and skip native 404s that will never land. */
async function recoverStuckBackups(query: Query): Promise<void> {
  const failed = await listFailedBackups(query);
  for (const row of failed) {
    if (row.lastError.includes("(400)") && notionPayloadHasIllegalDate(row.payload)) {
      await requeueBackup(query, row.id);
      continue;
    }
    if (!missingNotionPage(row.lastError)) continue;
    const mapped = await mappedNotionId(query, row.notionId);
    if (mapped) {
      await requeueBackup(query, row.id);
      continue;
    }
    if (await nativeRecordHasNoNotionPage(query, row)) {
      await markBackup(query, row.id, "skipped", "no-notion-page");
    }
  }
}

export async function runNotionBackup(input: {
  query: Query;
  dryRun: boolean;
  env?: object;
  fetchImpl?: typeof fetch;
  token?: string;
  limit?: number;
}): Promise<{ ok: true; dryRun: boolean; wrote: boolean; planned: BackupPlan[]; done: number; skipped: number; failed: number; exhausted: { id: string; notionId: string; attempts: number; lastError: string }[] }> {
  const env = input.env ?? process.env;
  const live = !(input.dryRun || !notionBackupOn(env) || neonOnlyOn(env));
  const n2=await openN2Runtime(input.query,env);
  if (live) await recoverStuckBackups(input.query);
  const rows = await listPendingBackups(input.query, input.limit ?? 20);
  const plans=await Promise.all(rows.map(async row=>n2&&await n2BackupHeld(n2,row)?{id:row.id,kind:row.kind,notionId:row.notionId,action:"skip" as const,reason:"n2-authority-hold"}:planBackup(row,env)));
  const planned=plans;
  if (!live) {
    const exhausted = exhaustedView(await listExhaustedBackups(input.query));
    if (exhausted.length > 0) console.error("notion backup exhausted", exhausted.map((row) => `${row.notionId}:${row.attempts}:${row.lastError}`).join(" | "));
    return { ok: true, dryRun: true, wrote: false, planned, done: 0, skipped: planned.filter((item) => item.action === "skip").length, failed: 0, exhausted };
  }
  const token = (input.token ?? process.env.NOTION_TOKEN ?? "").trim();
  const fetchImpl = input.fetchImpl ?? fetch;
  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    // Do not consume or mark a held pending row as permanently skipped: it
    // remains available for independent review, but never calls Notion here.
    if(n2&&await n2BackupHeld(n2,row)){skipped++;continue}
    if (row.status === "failed" && await supersededByLaterBackup(input.query, row, env)) {
      await markBackup(input.query, row.id, "skipped", "superseded");
      skipped += 1;
      continue;
    }
    const plan = planBackup(row, env);
    if (plan.action === "skip") {
      await markBackup(input.query, row.id, "skipped", plan.reason);
      skipped += 1;
      continue;
    }
    if (!token) {
      await markBackup(input.query, row.id, "failed", "Notion is not connected.");
      failed += 1;
      continue;
    }
    const comment = typeof row.payload.comment === "string" ? row.payload.comment.trim() : "";
    const create = row.payload.create && typeof row.payload.create === "object" ? row.payload.create as { dataSourceId?: string; databaseId?: string; properties?: Record<string, unknown>; localId?: string } : null;
    if (!create && await nativeRecordHasNoNotionPage(input.query, row)) {
      await markBackup(input.query, row.id, "skipped", "no-notion-page");
      skipped += 1;
      continue;
    }
    const mapped = await mappedNotionId(input.query, row.notionId);
    const targetId = mapped || row.notionId;
    const patched = comment
      ? await commentNotion(targetId, comment, fetchImpl, token)
      : create && (create.dataSourceId || create.databaseId)
        ? await createNotionPage({ dataSourceId: create.dataSourceId, databaseId: create.databaseId }, create.properties ?? propertiesOf(row.payload), fetchImpl, token, input.query, create.localId ?? row.notionId)
        : await patchNotion(targetId, propertiesOf(row.payload), fetchImpl, token, row.payload.archive === true, input.query);
    if (!patched.ok) {
      if (missingNotionPage(patched.error) && await nativeRecordHasNoNotionPage(input.query, row)) {
        await markBackup(input.query, row.id, "skipped", "no-notion-page");
        skipped += 1;
        continue;
      }
      await markBackup(input.query, row.id, "failed", patched.error);
      failed += 1;
      continue;
    }
    await markBackup(input.query, row.id, "done");
    done += 1;
  }
  const exhausted = exhaustedView(await listExhaustedBackups(input.query));
  if (exhausted.length > 0) console.error("notion backup exhausted", exhausted.map((row) => `${row.notionId}:${row.attempts}:${row.lastError}`).join(" | "));
  return { ok: true, dryRun: false, wrote: done > 0, planned, done, skipped, failed, exhausted };
}
