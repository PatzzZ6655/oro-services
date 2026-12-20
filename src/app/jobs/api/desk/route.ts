import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import { applyCutoffDeskDocs, chooseDeskJobs, fillMissingJobCreatedAt, keepNeonOwnedDeskDocs, loadJobCreatedAtMap, loadNeonDeskDocs } from "@/lib/platform/cutover/source";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { loadContactMutesForJobs } from "@/lib/platform/contacts/mute-store";
import { emailIsMuted, phoneIsMuted } from "@/lib/platform/contacts/mute";
import { loadIntroBounces } from "@/lib/platform/intro/bounce-store";
import { muteJobKey } from "@/lib/platform/contacts/mute";
import { deskInvoiceFromPage, deskQuoteFromPage, joinDeskRows, type DeskDoc } from "@/lib/jobs-app/desk-list";
import { loadCustomerEmailTitles } from "@/lib/jobs-app/clients";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { applyLatestDocumentAmounts, applyStoredDocumentAmounts } from "@/lib/jobs-app/doc-amount-read";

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
  for (let page = 0; page < 20; page += 1) {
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
  const notionJobs = await listDeskNotionJobs(business);
  const copied = neonPrimaryOn() ? await listNeonDeskJobs(business).catch(() => []) : [];
  const loaded = chooseDeskJobs(notionJobs, copied);
  const marks = await loadJobStepMarks(loaded.map((job) => job.jobId));
  const mutes = await loadContactMutesForJobs(loaded.map((job) => job.jobId));
  const bounces = await loadIntroBounces(loaded.map((job) => job.jobId));
  const jobs = loaded.map((job) => {
    const key = muteJobKey(job.jobId);
    const jobMutes = mutes.get(key) ?? [];
    const bounce = bounces.get(key);
    return {
    jobId: job.jobId,
    business: job.business,
    address: job.address,
    title: job.title,
    status: job.status,
    tenantName: job.tenant ?? "",
    tenantPhone: job.tenantPhone ?? "",
    tenantEmail: job.tenantEmail ?? "",
    tenantPhoneMuted: phoneIsMuted(job.tenantPhone ?? "", jobMutes),
    tenantEmailMuted: emailIsMuted(job.tenantEmail ?? "", jobMutes),
    scheduled: (job.scheduled ?? "").slice(0, 10),
    pmEmail: job.pmEmail ?? "",
    vacant: job.vacant === true,
    keyPickupOn: job.keyPickupOn ?? "",
    keyEmailStatus: job.keyEmailStatus ?? "",
    keysReturned: job.keysReturned === true,
    description: job.description ?? "",
    departedOn: (job.departedAt ?? "").slice(0, 10),
    completedOn: (job.completedAt ?? "").slice(0, 10),
    editedAt: job.editedAt ?? "",
    introStatus: bounce ? "bounced" : (job.introEmailStatus ?? ""),
    introAt: job.introEmailAt ?? "",
    introBouncedAt: bounce?.bouncedAt ?? "",
    introSkippedAt: marks.get(job.jobId.replace(/-/g, ""))?.introSkippedAt ?? "",
    smsSkippedAt: marks.get(job.jobId.replace(/-/g, ""))?.smsSkippedAt ?? "",
    bookSkippedAt: marks.get(job.jobId.replace(/-/g, ""))?.bookSkippedAt ?? "",
    departSkippedAt: marks.get(job.jobId.replace(/-/g, ""))?.departSkippedAt ?? "",
    photoSkippedAt: marks.get(job.jobId.replace(/-/g, ""))?.photoSkippedAt ?? "",
    statusStepMode: marks.get(job.jobId.replace(/-/g, ""))?.statusStepMode ?? "",
    completionEmailed: job.completionEmailed === true,
    native: job.native === true,
    notionPageId: job.notionPageId ?? "",
    };
  });
  const createdByJob = neonPrimaryOn()
    ? await loadJobCreatedAtMap().catch(() => new Map<string, string>())
    : new Map<string, string>();
  if (neonPrimaryOn()) {
    fillMissingJobCreatedAt(createdByJob, notionJobs);
    for (const job of loaded) {
      if (job.createdAt) createdByJob.set(job.jobId.replace(/-/g, "").toLowerCase(), job.createdAt);
    }
  }
  const [quotes, invoices, customerTitles] = await Promise.all([
    recentDocs(business, "quote").then(async (rows) => {
      const neonDocs = neonPrimaryOn() ? await loadNeonDeskDocs(business, "quote").catch(() => []) : [];
      const sourced = neonPrimaryOn() ? applyCutoffDeskDocs(rows, neonDocs, createdByJob) : rows;
      const cached = await applyStoredDocumentAmounts(sourced.map((row) => ({ ...row, amountInc: row.amountInc ?? "", kind: "quote" as const })));
      const owned = neonPrimaryOn() ? keepNeonOwnedDeskDocs(cached, neonDocs, createdByJob) : cached;
      const readable = owned.map((row) => {
        if (row.docId && row.pdfUrl) return { ...row, amountInc: row.amountInc ?? "", kind: "quote" as const };
        const notion = rows.find((item) => item.jobId.replace(/-/g, "") === row.jobId.replace(/-/g, "") && item.number.trim().toLowerCase() === row.number.trim().toLowerCase());
        return { ...row, amountInc: row.amountInc ?? "", kind: "quote" as const, docId: row.docId || notion?.docId || "", pdfUrl: row.pdfUrl || notion?.pdfUrl || "" };
      });
      return applyLatestDocumentAmounts(readable);
    }),
    recentDocs(business, "invoice").then(async (rows) => {
      const neonDocs = neonPrimaryOn() ? await loadNeonDeskDocs(business, "invoice").catch(() => []) : [];
      const sourced = neonPrimaryOn() ? applyCutoffDeskDocs(rows, neonDocs, createdByJob) : rows;
      const cached = await applyStoredDocumentAmounts(sourced.map((row) => ({ ...row, amountInc: row.amountInc ?? "", kind: "invoice" as const })));
      return neonPrimaryOn() ? keepNeonOwnedDeskDocs(cached, neonDocs, createdByJob) : cached;
    }),
    loadCustomerEmailTitles(business),
  ]);
  return jobsJson({
    ok: true,
    business,
    customerTitles,
    rows: joinDeskRows(jobs, quotes, invoices).map((row) => ({
      ...row,
      address: row.address || row.title,
    })),
  });
}
