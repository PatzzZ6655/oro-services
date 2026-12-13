import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { listNoteJobs } from "@/lib/jobs-app/job-notes-store";
import { listTestNotionJobs } from "@/lib/sms-reply-jobs";
import { deskInvoiceFromPage, deskQuoteFromPage, joinDeskRows, mergeDeskJobs, type DeskDoc } from "@/lib/jobs-app/desk-list";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

export const maxDuration = 60;

const notionVersion = "2025-09-03";
const sources: Record<Business, { quote: string; invoice: string }> = {
  emoro: { quote: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee", invoice: "51b12b54-f7c5-4609-9448-536d94d98780" },
  emporo: { quote: "ee091037-f9ca-8218-b523-87b16fdf4085", invoice: "d4e91037-f9ca-82ce-891a-87e75d0b6490" },
};

async function recentDocs(business: Business, kind: "quote" | "invoice"): Promise<DeskDoc[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  const found: DeskDoc[] = [];
  let cursor = "";
  for (let page = 0; page < 6; page += 1) {
    const body: Record<string, unknown> = { page_size: 100, sorts: [{ timestamp: "created_time", direction: "descending" }] };
    if (cursor) body.start_cursor = cursor;
    const response = await fetch(`https://api.notion.com/v1/data_sources/${sources[business][kind]}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) break;
    const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
    for (const item of json.results ?? []) {
      const doc = kind === "quote" ? deskQuoteFromPage(item) : deskInvoiceFromPage(item);
      if (doc) found.push(doc);
    }
    if (json.has_more !== true || !json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return found;
}

/** Invoices linked to these jobs. A newest-page scan misses invoices on the jobs this list shows. */
async function invoicesForJobs(business: Business, jobIds: readonly string[]): Promise<DeskDoc[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token || jobIds.length === 0) return [];
  const found: DeskDoc[] = [];
  const seen = new Set<string>();
  for (const jobId of jobIds) {
    let cursor = "";
    for (let page = 0; page < 3; page += 1) {
      const body: Record<string, unknown> = {
        page_size: 100,
        filter: { property: "Job", relation: { contains: jobId.replace(/-/g, "") } },
      };
      if (cursor) body.start_cursor = cursor;
      const response = await fetch(`https://api.notion.com/v1/data_sources/${sources[business].invoice}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!response?.ok) break;
      const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
      for (const item of json.results ?? []) {
        const doc = deskInvoiceFromPage(item);
        if (!doc || seen.has(doc.pageId)) continue;
        seen.add(doc.pageId);
        found.push(doc);
      }
      if (json.has_more !== true || !json.next_cursor) break;
      cursor = json.next_cursor;
    }
  }
  return found;
}

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const input = body && typeof body === "object" ? body as { business?: unknown } : {};
  const business: Business = isBusiness(input.business) ? input.business : "emoro";
  const listed = await listNoteJobs();
  if (listed.status !== 200) return jobsJson({ ok: false, message: listed.message }, listed.status);
  const active = listed.jobs.filter((job) => job.business === business);
  const tests = await listTestNotionJobs(business);
  const jobs = mergeDeskJobs(active, tests.map((job) => ({
    jobId: job.jobId,
    business: job.business,
    address: job.address,
    title: job.title,
    status: job.status,
  })));
  const [quotes, invoices] = await Promise.all([
    recentDocs(business, "quote"),
    invoicesForJobs(business, jobs.map((job) => job.jobId)),
  ]);
  return jobsJson({
    ok: true,
    business,
    rows: joinDeskRows(jobs, quotes, invoices).map((row) => ({
      ...row,
      address: row.address || row.title,
    })),
  });
}
