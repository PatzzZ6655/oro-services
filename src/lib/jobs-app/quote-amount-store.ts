import type { Query } from "@/lib/jobs/queries";
import { quotedAmountExFromDocument } from "@/lib/jobs-app/doc-amount";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";

export type QuoteAmountWriteRow = {
  id?: string;
  pageId?: string;
  jobId?: string;
  docId: string;
  amountInc: string;
  amountEx?: string;
};

type OpenedQuery = { query: Query; branch: string };

let testOpen: OpenedQuery | null | undefined;

/** Test hook. Pass null to skip database writes. */
export function useQuoteAmountStoreForTests(opened: OpenedQuery | null | undefined): void {
  testOpen = opened;
}

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function money(value: string | number | null | undefined): string {
  if (value == null || value === "") return "";
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toFixed(2) : "";
}

function copyBranch(branch: string): boolean {
  if (!branch || branch === productionBranchId || branch.includes(productionBranchId)) return false;
  return branch === testBranchId || branch.includes(testBranchId);
}

async function openCopy(): Promise<Query | null> {
  if (testOpen !== undefined) {
    if (!testOpen || !copyBranch(testOpen.branch)) return null;
    return testOpen.query;
  }
  const opened = await openBillingQuery().catch(() => null);
  if (!opened || !copyBranch(opened.branch)) return null;
  return opened.query;
}

function quoteKey(row: QuoteAmountWriteRow): string {
  return (row.id || row.pageId || "").trim();
}

/** True when a post-cutoff quote already has a document amount, so a Notion copy must keep the stored total. */
export async function quoteKeepsDocumentAmount(query: Query, quoteId: string): Promise<boolean> {
  const id = quoteId.trim();
  if (!id) return false;
  try {
    const rows = await query<{ amount_inc: string | null; amount_ex: string | null; notion_created_at: string | Date | null }>(
      `SELECT c.amount_inc, c.amount_ex, j.notion_created_at
       FROM platform.quotes q
       LEFT JOIN platform.jobs j ON j.notion_id = q.job_id OR replace(j.notion_id, '-', '') = replace(q.job_id, '-', '')
       LEFT JOIN platform.documents d
         ON (d.parent_id = q.notion_id OR replace(d.parent_id, '-', '') = replace(q.notion_id, '-', ''))
        AND d.parent_kind = 'quote' AND d.label = 'quote_doc'
       LEFT JOIN platform.document_amount_cache c ON c.file_id = d.external_id
       WHERE q.notion_id = $1 OR replace(q.notion_id, '-', '') = replace($1, '-', '')
       LIMIT 1`,
      [id],
    );
    const row = rows[0];
    if (!row || !ownDatabaseForCreatedAt(row.notion_created_at)) return false;
    return Boolean((row.amount_inc ?? "").trim() || (row.amount_ex ?? "").trim());
  } catch {
    return false;
  }
}

async function findQuote(query: Query, row: QuoteAmountWriteRow): Promise<{
  notion_id: string;
  job_id: string | null;
  quoted_amount_ex_gst: string | number | null;
  job_amount_ex_gst: string | number | null;
  notion_created_at: string | Date | null;
} | null> {
  const quoteId = quoteKey(row);
  const docId = row.docId.trim();
  if (!quoteId && !docId) return null;
  const rows = await query<{
    notion_id: string;
    job_id: string | null;
    quoted_amount_ex_gst: string | number | null;
    job_amount_ex_gst: string | number | null;
    notion_created_at: string | Date | null;
  }>(
    `SELECT q.notion_id, q.job_id, q.quoted_amount_ex_gst, j.amount_ex_gst AS job_amount_ex_gst, j.notion_created_at
     FROM platform.quotes q
     LEFT JOIN platform.jobs j ON j.notion_id = q.job_id OR replace(j.notion_id, '-', '') = replace(q.job_id, '-', '')
     LEFT JOIN platform.documents d
       ON (d.parent_id = q.notion_id OR replace(d.parent_id, '-', '') = replace(q.notion_id, '-', ''))
      AND d.parent_kind = 'quote' AND d.label = 'quote_doc'
     WHERE ($1 <> '' AND (q.notion_id = $1 OR replace(q.notion_id, '-', '') = replace($1, '-', '')))
        OR ($2 <> '' AND d.external_id = $2)
     LIMIT 1`,
    [quoteId, docId],
  ).catch(() => []);
  return rows[0] ?? null;
}

/** Writes the document amount onto the matching owned quote. Other quotes stay unchanged. */
export async function persistQuoteDocumentAmounts(rows: readonly QuoteAmountWriteRow[]): Promise<void> {
  const query = await openCopy();
  if (!query) return;
  const seen = new Set<string>();
  for (const row of rows) {
    const amountEx = quotedAmountExFromDocument(row.amountInc, row.amountEx ?? "");
    if (!amountEx) continue;
    const found = await findQuote(query, row);
    if (!found?.notion_id) continue;
    const key = sameId(found.notion_id);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!ownDatabaseForCreatedAt(found.notion_created_at)) continue;
    const previous = money(found.quoted_amount_ex_gst);
    if (previous === amountEx) continue;
    try {
      await query(
        `UPDATE platform.quotes
         SET quoted_amount_ex_gst = $2
         WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
        [found.notion_id, amountEx],
      );
      const jobId = (found.job_id ?? row.jobId ?? "").trim();
      const jobAmount = money(found.job_amount_ex_gst);
      if (jobId && (jobAmount === "" || jobAmount === previous)) {
        await query(
          `UPDATE platform.jobs
           SET amount_ex_gst = $2
           WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
          [jobId, amountEx],
        );
      }
    } catch {
      continue;
    }
  }
}
