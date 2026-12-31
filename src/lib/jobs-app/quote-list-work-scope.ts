import type { Query } from "@/lib/jobs/queries";
import type { DocListRow } from "@/lib/jobs-app/doc-list";

export type QuoteJobScope = "current" | "history" | "unverified";
export type ScopedDocRow = DocListRow & { quoteJobScope?: QuoteJobScope };
type JobIdentity = { notion_id: string; business: string; status: string | null; inactive: boolean | null };
const closed = new Set(["complete", "cancelled", "bad debt", "refund"]);
const compact = (id: string) => id.trim().replace(/-/g, "").toLowerCase();

/** A history label requires one verified exact company and job identity.
 * Missing/ambiguous jobs remain visible in the current view. */
export function classifyQuoteJobScopes<T extends DocListRow>(rows: readonly T[], jobs: readonly JobIdentity[]): (T & { quoteJobScope?: QuoteJobScope })[] {
  const byId = new Map<string, JobIdentity[]>();
  for (const job of jobs) {
    const key = `${job.business}:${compact(job.notion_id)}`;
    const group = byId.get(key) ?? [];
    group.push(job);
    byId.set(key, group);
  }
  return rows.map(row => {
    if (row.kind !== "quote") return row;
    const matches = row.jobId.trim() ? byId.get(`${row.business}:${compact(row.jobId)}`) ?? [] : [];
    const job = matches.length === 1 ? matches[0] : undefined;
    const status = job?.status?.trim().toLowerCase() ?? "";
    const quoteJobScope: QuoteJobScope = !job ? "unverified" : job.inactive || closed.has(status) ? "history" : status ? "current" : "unverified";
    return { ...row, quoteJobScope };
  });
}

/** Narrow read, never mutate a financial or job record. A failed lookup cannot
 * hide anything. Only the Neon-only authoritative source calls this function. */
export async function loadQuoteJobScopes<T extends DocListRow>(query: Query | null, rows: readonly T[]): Promise<(T & { quoteJobScope?: QuoteJobScope })[]> {
  const ids = [...new Set(rows.filter(row=>row.kind==="quote"&&row.jobId.trim()).map(row=>compact(row.jobId)))];
  if (!ids.length || !query) return classifyQuoteJobScopes(rows, []);
  const jobs = await query<JobIdentity>(
    "SELECT notion_id,business,status,inactive FROM platform.jobs WHERE lower(replace(notion_id,'-','')) = ANY($1::text[])",
    [ids],
  ).catch(() => []);
  return classifyQuoteJobScopes(rows, jobs);
}

export function quoteRowsInWorkScope<T extends ScopedDocRow>(rows: readonly T[], includeHistory: boolean, search: string): T[] {
  // A search is never limited to current work; old quotations remain findable.
  return includeHistory || search.trim() ? [...rows] : rows.filter(row => row.kind !== "quote" || row.quoteJobScope !== "history");
}
