import {loadWorkflowOverlay,applyWorkflowOverlay} from "@/lib/platform/workflow/surface-overlay";
import type {OperationalDisplay} from "@/lib/platform/workflow/display";
import {deskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
import { openN2AggregateRuntime } from "@/lib/platform/cutover/n2-runtime";
import {loadN2DeskRegistry,mergeN2DeskJobs,mergeN2DeskDocuments,validateN2DeskPromoted} from "@/lib/platform/cutover/n2-desk-source";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import { applyCutoffDeskDocs, chooseDeskJobs, fillMissingJobCreatedAt, keepNeonOwnedDeskDocs, loadJobCreatedAtMap, loadNeonDeskDocs } from "@/lib/platform/cutover/source";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { loadVisitScheduleMap, overlayDeskScheduled } from "@/lib/platform/jobs/schedule-sync-store";
import { listJobStepLogsForJobs, loadFirstBookingAtMap, loadKeysCollectedMap } from "@/lib/platform/jobs/step-log-store";
import { deskStampFor, deskStepLogsFor } from "@/lib/jobs-app/desk-steps";
import { loadContactMutesForJobs } from "@/lib/platform/contacts/mute-store";
import { emailIsMuted, phoneIsMuted } from "@/lib/platform/contacts/mute";
import { loadIntroBounces } from "@/lib/platform/intro/bounce-store";
import { muteJobKey } from "@/lib/platform/contacts/mute";
import { deskDocsForJobs, deskJobsInScope, deskInvoiceFromPage, deskQuoteFromPage, joinDeskRows, type DeskDoc, type DeskListScope } from "@/lib/jobs-app/desk-list";
import { loadCustomerEmailTitles } from "@/lib/jobs-app/clients";
import type { Business } from "@/lib/jobs-app/types";
import { applyLatestDocumentAmounts, applyStoredDocumentAmounts } from "@/lib/jobs-app/doc-amount-read";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { Query } from "@/lib/jobs/queries";

const notionVersion = "2025-09-03";
const sources: Record<Business, { quote: string; invoice: string }> = {
  emoro: { quote: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee", invoice: "51b12b54-f7c5-4609-9448-536d94d98780" },
  emporo: { quote: "ee091037-f9ca-8218-b523-87b16fdf4085", invoice: "d4e91037-f9ca-82ce-891a-87e75d0b6490" },
};

async function recentDocs(business: Business, kind: "quote" | "invoice",strict=false): Promise<DeskDoc[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token){if(strict)throw Error("N2 Notion document list unconfigured");return []}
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
    if (!response?.ok){if(strict)throw Error("N2 Notion document list incomplete");break}
    const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
    if(strict&&(!Array.isArray(json.results)||typeof json.has_more!=="boolean"))throw Error("N2 Notion document page malformed");
    for (const item of json.results ?? []) {
      const doc = kind === "quote" ? deskQuoteFromPage(item) : deskInvoiceFromPage(item);
      if (doc) found.push(doc);
    }
    if (json.has_more !== true) return found;
    if(!json.next_cursor||json.next_cursor===cursor){if(strict)throw Error("N2 Notion document cursor incomplete");break}
    cursor = json.next_cursor;
  }
  if(strict)throw Error("N2 Notion document page limit");
  return found;
}

function neonDeskOn(): boolean {
  return neonPrimaryOn() || neonOnlyOn();
}

async function deskQuotes(
  rows: DeskDoc[],
  neonDocs: DeskDoc[],
  createdByJob: Map<string, string>,
  jobs: readonly { jobId: string }[],
): Promise<DeskDoc[]> {
  const sourced = neonOnlyOn() ? neonDocs : neonPrimaryOn() ? applyCutoffDeskDocs(rows, neonDocs, createdByJob) : rows;
  const scoped = deskDocsForJobs(sourced, jobs);
  const cached = await applyStoredDocumentAmounts(scoped.map((row) => ({ ...row, amountInc: row.amountInc ?? "", kind: "quote" as const })));
  const owned = neonOnlyOn() ? cached : neonPrimaryOn() ? keepNeonOwnedDeskDocs(cached, neonDocs, createdByJob) : cached;
  const readable = deskDocsForJobs(owned, jobs).map((row) => {
    if (row.docId && row.pdfUrl) return { ...row, amountInc: row.amountInc ?? "", kind: "quote" as const };
    const notion = neonOnlyOn() ? undefined : rows.find((item) => item.jobId.replace(/-/g, "") === row.jobId.replace(/-/g, "") && item.number.trim().toLowerCase() === row.number.trim().toLowerCase());
    return { ...row, amountInc: row.amountInc ?? "", kind: "quote" as const, docId: row.docId || notion?.docId || "", pdfUrl: row.pdfUrl || notion?.pdfUrl || "" };
  });
  return applyLatestDocumentAmounts(readable);
}

async function deskInvoices(
  rows: DeskDoc[],
  neonDocs: DeskDoc[],
  createdByJob: Map<string, string>,
  jobs: readonly { jobId: string }[],
): Promise<DeskDoc[]> {
  const sourced = neonOnlyOn() ? neonDocs : neonPrimaryOn() ? applyCutoffDeskDocs(rows, neonDocs, createdByJob) : rows;
  const scoped = deskDocsForJobs(sourced, jobs);
  const cached = await applyStoredDocumentAmounts(scoped.map((row) => ({ ...row, amountInc: row.amountInc ?? "", kind: "invoice" as const })));
  const owned = neonOnlyOn() ? cached : neonPrimaryOn() ? keepNeonOwnedDeskDocs(cached, neonDocs, createdByJob) : cached;
  return deskDocsForJobs(owned, jobs);
}

function deskJobsFromLoaded(
  loaded: readonly (SmsOpenJob&{operationalWorkflow?:OperationalDisplay})[],
  marks: Awaited<ReturnType<typeof loadJobStepMarks>>,
  mutes: Awaited<ReturnType<typeof loadContactMutesForJobs>>,
  bounces: Awaited<ReturnType<typeof loadIntroBounces>>,
  stepLogs: Awaited<ReturnType<typeof listJobStepLogsForJobs>>,
  keysCollected: Awaited<ReturnType<typeof loadKeysCollectedMap>>,
  firstBooking: Awaited<ReturnType<typeof loadFirstBookingAtMap>>,
) {
  return loaded.map((job) => {
    const key = muteJobKey(job.jobId);
    const jobMutes = mutes.get(key) ?? [];
    const bounce = bounces.get(key);
    return {
      jobId: job.jobId,
      business: job.business,
      address: job.address,
      title: job.title,
      status: job.status,
      operationalWorkflow:job.operationalWorkflow,
      tenantName: job.tenant ?? "",
      tenantPhone: job.tenantPhone ?? "",
      tenantEmail: job.tenantEmail ?? "",
      tenantPhoneMuted: phoneIsMuted(job.tenantPhone ?? "", jobMutes),
      tenantEmailMuted: emailIsMuted(job.tenantEmail ?? "", jobMutes),
      scheduled: (job.scheduled ?? "").slice(0, 10),
      pmEmail: job.pmEmail ?? "",
      vacant: job.vacant === true,
      contactParty: job.contactParty ?? "",
      keyPickupOn: job.keyPickupOn ?? "",
      keyEmailStatus: job.keyEmailStatus ?? "",
      keysReturned: job.keysReturned === true,
      keysCollectedAt: deskStampFor(keysCollected, job.jobId),
      firstBookingAt: deskStampFor(firstBooking, job.jobId),
      stepLogs: deskStepLogsFor(stepLogs, job.jobId),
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
}

/** Desktop /jobs/list payload. Neon-only skips every Notion job and document read. */
export async function loadDeskPayload(business: Business, scope: DeskListScope, query?: Query | null, email?:string) {
  const n2=await openN2AggregateRuntime(query);
  const workflowOverlay=email===undefined?new Map():await loadWorkflowOverlay(email,n2??query??undefined,business);
  const onlyNeon = neonOnlyOn();
  const neonOn = neonDeskOn()||Boolean(n2);
  const registry=n2?await loadN2DeskRegistry(n2,business):[];
  if(n2)await validateN2DeskPromoted(n2,registry,business);
  const [notionJobs, copied, createdByJob, customerTitles, quoteRows, invoiceRows, neonQuotes, neonInvoices] = await Promise.all([
    onlyNeon ? Promise.resolve([]) : n2 ? listDeskNotionJobs(business, undefined, "all", true) : listDeskNotionJobs(business, undefined, scope),
    neonOn ? n2 ? listNeonDeskJobs(business, n2, "all", true) : (workflowOverlay.size?listNeonDeskJobs(business, query, "all"):listNeonDeskJobs(business, query, scope)).catch(() => []) : Promise.resolve([]),
    neonOn ? loadJobCreatedAtMap(query).catch(() => new Map<string, string>()) : Promise.resolve(new Map<string, string>()),
    loadCustomerEmailTitles(business),
    onlyNeon ? Promise.resolve([]) : recentDocs(business, "quote",Boolean(n2)),
    onlyNeon ? Promise.resolve([]) : recentDocs(business, "invoice",Boolean(n2)),
    neonOn ? loadNeonDeskDocs(business, "quote", n2??query,Boolean(n2)).catch(e=>{if(n2)throw e;return []}) : Promise.resolve([]),
    neonOn ? loadNeonDeskDocs(business, "invoice", n2??query,Boolean(n2)).catch(e=>{if(n2)throw e;return []}) : Promise.resolve([]),
  ]);
  const routing=n2?mergeN2DeskJobs({business,registry,notion:notionJobs,neon:copied}):null;
  const loaded = deskJobsInScope(applyWorkflowOverlay(routing?.jobs??chooseDeskJobs(notionJobs, copied),workflowOverlay), scope);
  const jobIds = loaded.map((job) => job.jobId);
  const [marks, mutes, bounces, stepLogs, keysCollected, firstBooking] = await Promise.all([
    loadJobStepMarks(jobIds),
    loadContactMutesForJobs(jobIds),
    loadIntroBounces(jobIds),
    listJobStepLogsForJobs(jobIds),
    loadKeysCollectedMap(jobIds),
    loadFirstBookingAtMap(jobIds),
  ]);
  const jobs = overlayDeskScheduled(deskJobsFromLoaded(loaded, marks, mutes, bounces, stepLogs, keysCollected, firstBooking), await loadVisitScheduleMap(jobIds, query));
  if (neonOn) {
    fillMissingJobCreatedAt(createdByJob, notionJobs);
    for (const job of loaded) {
      if (job.createdAt) createdByJob.set(job.jobId.replace(/-/g, "").toLowerCase(), job.createdAt);
    }
  }
  const ordinary=routing?loaded.filter(j=>!routing.promoted.has(j.jobId.replace(/-/g,"").toLowerCase())):loaded;
  const [legacyQuotes, legacyInvoices] = await Promise.all([
    deskQuotes(quoteRows, neonQuotes, createdByJob, ordinary),
    deskInvoices(invoiceRows, neonInvoices, createdByJob, ordinary),
  ]);
  const quotes=routing?deskDocsForJobs(mergeN2DeskDocuments({legacy:legacyQuotes,neon:neonQuotes,promoted:routing.promoted,aliases:routing.aliases}),loaded):legacyQuotes;
  const invoices=routing?deskDocsForJobs(mergeN2DeskDocuments({legacy:legacyInvoices,neon:neonInvoices,promoted:routing.promoted,aliases:routing.aliases}),loaded):legacyInvoices;
  return {
    ok: true as const,
    business,
    scope,
    customerTitles,
    ...(n2&&scope==="active"?{n2Review:await deskN2HoldReview(n2,business)}:{}),
    rows: joinDeskRows(jobs, quotes, invoices).map((row) => ({
      ...row,
      address: row.address || row.title,
    })),
  };
}
