import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch, testBranchId } from "@/lib/platform/automations/types";

export type DocumentAmountCacheRow = {
  fileId: string;
  modifiedTime: string;
  amountInc: string;
  amountEx: string;
  amountNote: string;
  source: string;
  checkedAt: number;
};

export const documentAmountCacheTableSql = `CREATE TABLE IF NOT EXISTS platform.document_amount_cache (
  file_id TEXT PRIMARY KEY,
  modified_time TEXT NOT NULL DEFAULT '',
  amount_inc TEXT NOT NULL DEFAULT '',
  amount_ex TEXT NOT NULL DEFAULT '',
  amount_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

let ensured = false;
let testQuery: Query | null | undefined;

/** Test hook. Pass null to force memory-only mode. */
export function useDocumentAmountCacheQueryForTests(query: Query | null | undefined): void {
  testQuery = query;
  ensured = false;
}

function stampMs(value: string | Date | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

async function cacheQuery(): Promise<Query | null> {
  if (testQuery !== undefined) return testQuery;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  try {
    assertShadowBranch(opened.branch);
  } catch {
    return null;
  }
  if (opened.branch !== testBranchId) return null;
  return opened.query;
}

async function ensureTable(query: Query): Promise<boolean> {
  if (ensured) return true;
  try {
    if(!await runtimeSchemaVerified(query,"docAmount"))await query(documentAmountCacheTableSql);
    ensured = true;
    return true;
  } catch {
    return false;
  }
}

/** Loads cached amounts for the given Drive file ids. Missing table or DB falls back to empty. */
export async function loadDocumentAmountCache(fileIds: string[]): Promise<Map<string, DocumentAmountCacheRow>> {
  const found = new Map<string, DocumentAmountCacheRow>();
  const ids = [...new Set(fileIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return found;
  const query = await cacheQuery();
  if (!query) return found;
  // Reads must not create/alter the cache table. Migration 047 owns it.
  try {
    const rows = await query<{
      file_id: string;
      modified_time: string;
      amount_inc: string;
      amount_ex: string;
      amount_note: string;
      source: string;
      checked_at: string | Date;
    }>(
      `SELECT file_id, modified_time, amount_inc, amount_ex, amount_note, source, checked_at
       FROM platform.document_amount_cache
       WHERE file_id = ANY($1)`,
      [ids],
    );
    for (const row of rows) {
      const fileId = row.file_id?.trim() ?? "";
      if (!fileId) continue;
      found.set(fileId, {
        fileId,
        modifiedTime: row.modified_time ?? "",
        amountInc: row.amount_inc ?? "",
        amountEx: row.amount_ex ?? "",
        amountNote: row.amount_note ?? "",
        source: row.source ?? "",
        checkedAt: stampMs(row.checked_at),
      });
    }
  } catch {
    return found;
  }
  return found;
}

/** Writes one cache row. Failures stay silent so a missing table cannot break the list. */
export async function upsertDocumentAmountCache(row: {
  fileId: string;
  modifiedTime: string;
  amountInc: string;
  amountEx: string;
  amountNote: string;
  source: string;
}): Promise<void> {
  const fileId = row.fileId.trim();
  if (!fileId) return;
  const query = await cacheQuery();
  if (!query) return;
  if (!(await ensureTable(query))) return;
  try {
    await query(
      `INSERT INTO platform.document_amount_cache
         (file_id, modified_time, amount_inc, amount_ex, amount_note, source, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (file_id) DO UPDATE SET
         modified_time = EXCLUDED.modified_time,
         amount_inc = EXCLUDED.amount_inc,
         amount_ex = EXCLUDED.amount_ex,
         amount_note = EXCLUDED.amount_note,
         source = EXCLUDED.source,
         checked_at = now()`,
      [fileId, row.modifiedTime, row.amountInc, row.amountEx, row.amountNote, row.source],
    );
  } catch {
    return;
  }
}
