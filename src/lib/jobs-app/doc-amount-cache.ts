import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import type { DocumentAmount } from "@/lib/jobs-app/doc-amount";

export type StoredAmount = DocumentAmount & { modified: string };

/** Reads cached file amounts. A missing table or a refused database leaves the list unchanged. */
export async function readStoredAmounts(fileIds: readonly string[]): Promise<Map<string, StoredAmount>> {
  const found = new Map<string, StoredAmount>();
  const ids = [...new Set(fileIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return found;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return found;
  const rows = await opened.query<{ file_id: string; modified_time: string; amount_inc: string; amount_ex: string; amount_note: string }>(
    `SELECT file_id, modified_time, amount_inc, amount_ex, amount_note
     FROM platform.document_amount_cache
     WHERE file_id = ANY($1::text[])`,
    [ids],
  ).catch(() => []);
  for (const row of rows) {
    if (!row.amount_inc && !row.amount_ex && !row.amount_note) continue;
    found.set(row.file_id, {
      modified: row.modified_time ?? "",
      amountInc: row.amount_inc ?? "",
      amountEx: row.amount_ex ?? "",
      note: row.amount_note ?? "",
      source: "cache",
    });
  }
  return found;
}

/** Saves a found amount. Empty reads are not stored. */
export async function writeStoredAmount(fileId: string, modified: string, amount: DocumentAmount): Promise<void> {
  if (!fileId.trim() || (!amount.amountInc && !amount.amountEx && !amount.note)) return;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return;
  await opened.query(
    `INSERT INTO platform.document_amount_cache (file_id, modified_time, amount_inc, amount_ex, amount_note, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (file_id) DO UPDATE SET
       modified_time = EXCLUDED.modified_time,
       amount_inc = EXCLUDED.amount_inc,
       amount_ex = EXCLUDED.amount_ex,
       amount_note = EXCLUDED.amount_note,
       updated_at = now()`,
    [fileId, modified, amount.amountInc, amount.amountEx, amount.note],
  ).catch(() => undefined);
}
