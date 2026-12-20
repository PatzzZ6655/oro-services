import type { Query } from "@/lib/jobs/queries";
import { backupSkipReason } from "@/lib/platform/cutover/skip";
import { notionBackupOn } from "@/lib/platform/cutover/flags";
import { listPendingBackups, markBackup, type OutboxRow } from "@/lib/platform/cutover/outbox";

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
  if (create && typeof create === "object" && typeof (create as { dataSourceId?: unknown }).dataSourceId === "string") {
    return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
  }
  if (Object.keys(propertiesOf(payload)).length === 0) return { id: row.id, kind: row.kind, notionId: row.notionId, action: "skip", reason: "empty-patch" };
  return { id: row.id, kind: row.kind, notionId: row.notionId, action: "patch", reason: "" };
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

async function createNotionPage(
  dataSourceId: string,
  properties: Record<string, unknown>,
  fetchImpl: typeof fetch,
  token: string,
  query: Query,
  localId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (localId) {
    const existing = await query<{ before_text: string }>(`SELECT before_text FROM platform.job_edits WHERE id = $1`, [localId]).catch(() => []);
    if (existing[0]?.before_text?.trim()) return patchNotion(existing[0].before_text, properties, fetchImpl, token);
  }
  const response = await fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ parent: { type: "data_source_id", data_source_id: dataSourceId }, properties }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, error: `Notion create failed (${response?.status ?? 0}).` };
  const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
  const notionId = typeof json?.id === "string" ? json.id : "";
  if (localId && notionId) {
    await query(`UPDATE platform.job_edits SET before_text = $2 WHERE id = $1`, [localId, notionId]).catch(() => undefined);
  }
  return { ok: true };
}

async function patchNotion(notionId: string, properties: Record<string, unknown>, fetchImpl: typeof fetch, token: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, error: `Notion patch failed (${response?.status ?? 0}).` };
  return { ok: true };
}

export async function runNotionBackup(input: {
  query: Query;
  dryRun: boolean;
  env?: object;
  fetchImpl?: typeof fetch;
  token?: string;
  limit?: number;
}): Promise<{ ok: true; dryRun: boolean; wrote: boolean; planned: BackupPlan[]; done: number; skipped: number; failed: number }> {
  const env = input.env ?? process.env;
  const rows = await listPendingBackups(input.query, input.limit ?? 20);
  const planned = rows.map((row) => planBackup(row, env));
  if (input.dryRun || !notionBackupOn(env)) {
    return { ok: true, dryRun: true, wrote: false, planned, done: 0, skipped: planned.filter((item) => item.action === "skip").length, failed: 0 };
  }
  const token = (input.token ?? process.env.NOTION_TOKEN ?? "").trim();
  const fetchImpl = input.fetchImpl ?? fetch;
  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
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
    const create = row.payload.create && typeof row.payload.create === "object" ? row.payload.create as { dataSourceId?: string; properties?: Record<string, unknown>; localId?: string } : null;
    const patched = comment
      ? await commentNotion(row.notionId, comment, fetchImpl, token)
      : create?.dataSourceId
        ? await createNotionPage(create.dataSourceId, create.properties ?? propertiesOf(row.payload), fetchImpl, token, input.query, create.localId ?? "")
        : await patchNotion(row.notionId, propertiesOf(row.payload), fetchImpl, token);
    if (!patched.ok) {
      await markBackup(input.query, row.id, "failed", patched.error);
      failed += 1;
      continue;
    }
    await markBackup(input.query, row.id, "done");
    done += 1;
  }
  return { ok: true, dryRun: false, wrote: done > 0, planned, done, skipped, failed };
}
