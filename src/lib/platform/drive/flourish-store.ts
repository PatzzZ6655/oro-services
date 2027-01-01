import type { Query } from "@/lib/jobs/queries";

export const flourishQuoteStart = 1134;
export const flourishNotionSourceId = "42691037-f9ca-8175-8845-000b0bfb7522";

export type FlourishQuoteRow = {
  id: string;
  quoteNumber: string;
  jobId: string;
  status: string;
  docId: string;
  docUrl: string;
  issueDate: string;
};

export function formatFlourishNumber(sequence: number): string {
  return String(sequence).padStart(5, "0");
}

export function formatFlourishTestNumber(sequence: number): string {
  return `TEST_FQ_S${String(sequence).padStart(3, "0")}`;
}

/** Next real Flourish number. The first issued number is 01134. Test quotes do not call this. */
export async function claimFlourishQuoteNumber(query: Query, testJob: boolean): Promise<string | null> {
  const key = testJob ? "test" : "real";
  try {
    if (!testJob) {
      const used = await query<{ quote_number: string }>(
        `SELECT quote_number FROM platform.flourish_quotes WHERE is_test = false`,
      );
      const highest = used.reduce((max, row) => /^\d{5}$/.test(row.quote_number) ? Math.max(max, Number(row.quote_number)) : max, flourishQuoteStart - 1);
      await query(
        `UPDATE platform.flourish_quote_sequence SET next = GREATEST(next, $1) WHERE key = 'real'`,
        [highest + 1],
      );
    }
    const allocated = await query<{ allocated: number | string }>(
      `UPDATE platform.flourish_quote_sequence SET next = next + 1 WHERE key = $1 RETURNING next - 1 AS allocated`,
      [key],
    );
    const value = Number(allocated[0]?.allocated);
    if (!Number.isFinite(value) || value < 1) return null;
    if (!testJob && value < flourishQuoteStart) return null;
    return testJob ? formatFlourishTestNumber(value) : formatFlourishNumber(value);
  } catch {
    return null;
  }
}

export async function saveFlourishQuote(query: Query, row: {
  quoteNumber: string;
  jobId: string;
  business: string;
  testJob: boolean;
  issueDate: string;
  amountEx: string;
  docId: string;
}): Promise<string | null> {
  const docUrl = row.docId ? `https://docs.google.com/document/d/${row.docId}` : "";
  const saved = await query<{ id: string }>(
    `INSERT INTO platform.flourish_quotes (
       quote_number, job_id, business, is_test, status, issue_date, amount_ex_gst, doc_id, doc_url
     ) VALUES ($1, $2, $3, $4, 'Quote Created', $5, $6, $7, $8)
     RETURNING id`,
    [row.quoteNumber, row.jobId, row.business, row.testJob, row.issueDate, row.amountEx, row.docId, docUrl],
  );
  return saved[0]?.id ?? null;
}

export async function listFlourishQuotes(query: Query, jobId: string, business?: "emoro"|"emporo", strict=false): Promise<FlourishQuoteRow[]> {
  const rows = await query<{
    id: string;
    quote_number: string;
    job_id: string;
    status: string;
    doc_id: string;
    doc_url: string;
    issue_date: string;
  }>(
    `SELECT id, quote_number, job_id, status, doc_id, doc_url, issue_date
     FROM platform.flourish_quotes
     WHERE replace(job_id, '-', '') = replace($1, '-', '')${business?' AND business = $2':''}
     ORDER BY created_at`,
    business?[jobId,business]:[jobId],
  ).catch(error => {if(strict)throw error;return [];});
  return rows.map((row) => ({
    id: row.id,
    quoteNumber: row.quote_number,
    jobId: row.job_id,
    status: row.status,
    docId: row.doc_id,
    docUrl: row.doc_url,
    issueDate: row.issue_date,
  }));
}

export function flourishNotionCreate(input: { localId: string; quoteNumber: string; docId: string; issueDate: string }): Record<string, unknown> {
  const url = input.docId ? `https://docs.google.com/document/d/${input.docId}` : "";
  return {
    dataSourceId: flourishNotionSourceId,
    localId: input.localId,
    properties: {
      "Quote ID": { title: [{ type: "text", text: { content: input.quoteNumber } }] },
      "Google Doc ID": { rich_text: [{ type: "text", text: { content: input.docId } }] },
      "URL (Quote)": { url },
      Status: { select: { name: "Quote Created" } },
      ...(input.issueDate ? { "Issue Date": { date: { start: input.issueDate } } } : {}),
    },
  };
}
