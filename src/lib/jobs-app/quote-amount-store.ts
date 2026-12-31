import type { Query } from "@/lib/jobs/queries";
import { quotedAmountExFromDocument } from "@/lib/jobs-app/doc-amount";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { runQueryTransaction, queryTransactionRunner } from "@/lib/platform/invoices/query-transaction";
import { parseFrozenQuoteSnapshot } from "@/lib/platform/quotes/online/snapshot";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";

export type QuoteAmountWriteRow = {
  id?: string;
  pageId?: string;
  jobId?: string;
  number?: string;
  business?: string;
  kind?: "quote" | "invoice";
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

// Keep the protection on after a link-feature rollback in the Neon-only system.
function protectFormalAmounts(): boolean {
  return neonOnlyOn() || process.env.PLATFORM_LINK_PERSISTENCE_ENABLED === "1";
}

type FrozenAmount = { amountInc: string; amountEx: string };
type FormalAmountRow = {
  notion_id: string; business: string; quote_number: string; job_id: string;
  link_job_id: string | null; snapshot_json: unknown; snapshot_hash: string;
};

async function formalAmounts(query: Query, rows: readonly QuoteAmountWriteRow[]): Promise<Map<string, FrozenAmount>> {
  const ids = [...new Set(rows.filter(row => row.kind !== "invoice").map(row => sameId(quoteKey(row))).filter(Boolean))];
  const found = new Map<string, FrozenAmount>();
  if (!ids.length) return found;
  const links = await query<FormalAmountRow>(
    `SELECT q.notion_id, q.business, q.quote_number, q.job_id,
       l.job_id AS link_job_id, l.snapshot_json, l.snapshot_hash
       FROM platform.quotes q JOIN platform.quote_links l
         ON l.org_id='oro' AND l.business=q.business AND l.legal_entity_id=q.business AND l.quote_id=q.quote_number
       WHERE lower(replace(q.notion_id,'-',''))=ANY($1::text[])
         AND l.status=ANY(ARRAY['draft','published','accepted'])
         AND l.snapshot_json ? 'formalPdf'`,
    [ids],
  );
  for (const link of links) {
    const key = sameId(link.notion_id);
    const snapshot = parseFrozenQuoteSnapshot(link.snapshot_json);
    if (found.has(key) || !link.job_id || !link.link_job_id ||
      sameId(link.job_id) !== sameId(link.link_job_id) ||
      !snapshot?.formalPdf || snapshot.snapshotHash !== link.snapshot_hash ||
      snapshot.billingEntity !== link.business || snapshot.quoteNumber !== link.quote_number ||
      rows.some(row => sameId(quoteKey(row)) === key &&
        ((row.business && row.business !== link.business) ||
         (row.jobId && sameId(row.jobId) !== sameId(link.job_id)) ||
         (row.number && row.number !== link.quote_number)))) {
      throw new Error("Formal quote amount identity could not be verified");
    }
    found.set(key, {
      amountInc: (snapshot.totalIncGstCents / 100).toFixed(2),
      amountEx: (snapshot.subtotalExGstCents / 100).toFixed(2),
    });
  }
  return found;
}

/** Read only authoritative frozen amounts; never fall back to editable Docs on a
 * failed verification while persistent links / Neon-only mode are active. */
export async function loadFrozenQuoteAmounts(rows: readonly QuoteAmountWriteRow[]): Promise<Map<string, FrozenAmount>> {
  if (!protectFormalAmounts() || !rows.some(row => row.kind !== "invoice" && quoteKey(row))) return new Map();
  const query = await openCopy();
  if (!query) throw new Error("Formal quote authority unavailable");
  return formalAmounts(query, rows);
}

export function frozenQuoteAmountKey(row: QuoteAmountWriteRow): string {
  return sameId(quoteKey(row));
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

async function findQuote(query: Query, row: QuoteAmountWriteRow, strict = false): Promise<{
  notion_id: string;
  job_id: string | null;
  business: string;
  quote_number: string;
  quoted_amount_ex_gst: string | number | null;
  job_amount_ex_gst: string | number | null;
  notion_created_at: string | Date | null;
} | null> {
  const quoteId = quoteKey(row);
  const docId = strict && quoteId ? "" : row.docId.trim();
  if ((strict && !quoteId) || (!quoteId && !docId)) return null;
  const rows = await query<{
    notion_id: string;
    job_id: string | null;
    business: string;
    quote_number: string;
    quoted_amount_ex_gst: string | number | null;
    job_amount_ex_gst: string | number | null;
    notion_created_at: string | Date | null;
  }>(
    `SELECT q.notion_id, q.job_id, q.business, q.quote_number, q.quoted_amount_ex_gst, j.amount_ex_gst AS job_amount_ex_gst, j.notion_created_at
     FROM platform.quotes q
     LEFT JOIN platform.jobs j ON j.notion_id = q.job_id OR replace(j.notion_id, '-', '') = replace(q.job_id, '-', '')
     LEFT JOIN platform.documents d
       ON (d.parent_id = q.notion_id OR replace(d.parent_id, '-', '') = replace(q.notion_id, '-', ''))
      AND d.parent_kind = 'quote' AND d.label = 'quote_doc'
     WHERE ($1 <> '' AND (q.notion_id = $1 OR replace(q.notion_id, '-', '') = replace($1, '-', '')))
        OR ($2 <> '' AND d.external_id = $2)
     LIMIT 2`,
    [quoteId, docId],
  ).catch(() => []);
  const result = rows[0];
  if (!result || (strict && (rows.length !== 1 ||
    (row.business && row.business !== result.business) ||
    (row.number && row.number !== result.quote_number) ||
    (row.jobId && sameId(row.jobId) !== sameId(result.job_id ?? ""))))) return null;
  return result;
}

/** Writes the document amount onto the matching owned quote. Other quotes stay unchanged. */
export async function persistQuoteDocumentAmounts(rows: readonly QuoteAmountWriteRow[]): Promise<void> {
  const query = await openCopy();
  if (!query) return;
  const seen = new Set<string>();
  for (const row of rows) {
    const amountEx = quotedAmountExFromDocument(row.amountInc, row.amountEx ?? "");
    if (!amountEx) continue;
    if (row.kind === "invoice") continue;
    const protectedMode = protectFormalAmounts();
    const found = await findQuote(query, row, protectedMode);
    if (!found?.notion_id) continue;
    const key = sameId(found.notion_id);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!ownDatabaseForCreatedAt(found.notion_created_at)) continue;
    const previous = money(found.quoted_amount_ex_gst);
    if (previous === amountEx) continue;
    try {
      const write = async (tx: Query) => {
        let current = found;
        if (protectedMode) {
          // Formal publication locks the same quote before signing its amount.
          // Re-read after acquiring the lock, then check links in a new statement.
          const locked = await tx<{ notion_id: string }>(
            `SELECT notion_id FROM platform.quotes WHERE notion_id=$1 FOR UPDATE`,
            [found.notion_id],
          );
          if (locked.length !== 1) return;
          const latest = await findQuote(tx, { ...row, id: found.notion_id }, true);
          if (!latest || !ownDatabaseForCreatedAt(latest.notion_created_at)) return;
          if ((await formalAmounts(tx, [{ ...row, id: found.notion_id }])).size) return;
          current = latest;
        }
        const prior = money(current.quoted_amount_ex_gst);
        if (prior === amountEx) return;
        await tx(
          `UPDATE platform.quotes
           SET quoted_amount_ex_gst = $2
           WHERE notion_id = $1`,
          [current.notion_id, amountEx],
        );
        const jobId = (current.job_id ?? "").trim();
        const jobAmount = money(current.job_amount_ex_gst);
        if (jobId && (jobAmount === "" || jobAmount === prior)) {
          if (protectedMode) {
            await tx(
              `UPDATE platform.jobs
               SET amount_ex_gst = $2
               WHERE (notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', ''))
                 AND (amount_ex_gst IS NULL OR amount_ex_gst = $3::numeric)`,
              [jobId, amountEx, prior || null],
            );
          } else {
            await tx(
              `UPDATE platform.jobs SET amount_ex_gst=$2
               WHERE notion_id=$1 OR replace(notion_id,'-','')=replace($1,'-','')`,
              [jobId, amountEx],
            );
          }
        }
      };
      if (protectedMode) {
        if (!queryTransactionRunner(query)) continue;
        await runQueryTransaction(query, write);
      } else await write(query);
    } catch {
      continue;
    }
  }
}
