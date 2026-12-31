import {openN2AggregateRuntime} from "@/lib/platform/cutover/n2-runtime";
import {loadN2RoutedJobs} from "@/lib/sms-reply-jobs";
import type { Query } from "@/lib/jobs/queries";
import type { Business, JobsError, JobsResult, TodayJob } from "@/lib/jobs-app/types";
import { saveTodayDiffs, todayDiffs, type TodayDiff } from "@/lib/jobs-app/today-diff";
import { listToday } from "@/lib/jobs-app/webhooks";
import { platformSources } from "@/lib/platform/catalog";
import { dateEnd, dateStart, plain, rollupText, selectName } from "@/lib/platform/fields";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { mergeTodayRowsByCutoff } from "@/lib/platform/cutover/source";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

/** Off unless the env is exactly 1. The Make list stays in place. */
export function jobsTodayEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_JOBS_TODAY?: string }).PLATFORM_NATIVE_JOBS_TODAY === "1";
}

const closed = new Set(["Complete", "Cancelled", "Mark as Job Finish"]);

export function melbourneToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function shiftDay(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, (date || 1) + count)).toISOString().slice(0, 10);
}

/** Make keeps a job when the scheduled range covers today, and the start is within the last 30 days. */
export function scheduledCoversToday(start: string, end: string, today: string): boolean {
  const startDay = start.trim().slice(0, 10);
  const endDay = (end.trim() || start).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(endDay)) return false;
  if (startDay > today || startDay < shiftDay(today, -30)) return false;
  return endDay >= today;
}

/** The test mobile, or a title or address that starts with test. Real jobs stay out. */
export function isJobsTodayTest(input: { title: string; address: string; phones: readonly string[] }): boolean {
  if (input.phones.some((phone) => isTestJob(phone))) return true;
  const title = input.title.trim().toLowerCase();
  const address = input.address.trim().toLowerCase();
  return title.startsWith("test") || address.startsWith("test");
}

export type TodayRow = {
  id: string;
  business: string;
  title: string | null;
  address: string | null;
  status: string | null;
  scheduled_at: string | null;
  scheduled_end: string | null;
  phones: string | null;
  createdAt?: string | null;
};

/** Emoro first, then Emporo. Inside each brand, the earliest start comes first. */
export function orderTodayJobs(jobs: readonly TodayJob[]): TodayJob[] {
  const rank = (business: string) => (business === "emoro" ? 0 : 1);
  return [...jobs].sort((left, right) => rank(left.business) - rank(right.business) || left.scheduled.localeCompare(right.scheduled) || left.jobId.localeCompare(right.jobId));
}

export function todayJobsFromRows(rows: readonly TodayRow[], today: string, testOnly = true): TodayJob[] {
  const jobs: TodayJob[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.business !== "emoro" && row.business !== "emporo") continue;
    const status = (row.status ?? "").trim();
    if (closed.has(status)) continue;
    const scheduled = (row.scheduled_at ?? "").trim();
    if (!scheduledCoversToday(scheduled, row.scheduled_end ?? "", today)) continue;
    const phones = (row.phones ?? "").split(",").map((phone) => phone.trim()).filter(Boolean);
    const title = (row.title ?? "").trim();
    const address = (row.address ?? "").trim();
    if (testOnly && !isJobsTodayTest({ title, address, phones })) continue;
    const key = `${row.business}:${row.id}`;
    if (seen.has(key) || !row.id || !title) continue;
    seen.add(key);
    jobs.push({
      business: row.business as Business,
      jobId: row.id,
      title,
      address,
      status,
      scheduled,
    });
  }
  return orderTodayJobs(jobs);
}

const todaySql = `SELECT j.notion_id AS id, j.business, COALESCE(j.title, '') AS title, COALESCE(j.address, '') AS address,
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status,
      COALESCE(j.scheduled_at, '') AS scheduled_at, COALESCE(j.scheduled_end, '') AS scheduled_end,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '')
        || ',' || COALESCE(j.schedule_contact_phone, '') AS phones,
      COALESCE(j.notion_created_at::text, '') AS "createdAt"
    FROM platform.jobs j
    WHERE ${SQL_JOB_EXCLUDE_STAGE2C_J}`;

export async function loadTodayRows(query: Query): Promise<TodayRow[]> {
  return query<TodayRow>(todaySql);
}

function sameJob(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

/** Notion fills a missing job and replaces a stale status or time. The copy keeps a phone the Notion row does not have. Nothing is written. */
export function mergeTodayRows(copyRows: readonly TodayRow[], notionRows: readonly TodayRow[]): TodayRow[] {
  const byId = new Map<string, TodayRow>();
  for (const row of copyRows) byId.set(sameJob(row.id), row);
  for (const row of notionRows) {
    const key = sameJob(row.id);
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, row);
      continue;
    }
    byId.set(key, {
      ...existing,
      title: (row.title ?? "").trim() || existing.title,
      address: (row.address ?? "").trim() || existing.address,
      status: (row.status ?? "").trim() || existing.status,
      scheduled_at: (row.scheduled_at ?? "").trim() || existing.scheduled_at,
      scheduled_end: (row.scheduled_end ?? "").trim() || existing.scheduled_end,
      phones: (existing.phones ?? "").replace(/,/g, "").trim() ? existing.phones : row.phones,
    });
  }
  return [...byId.values()];
}

/** Six pages of 100. A seventh page is not read; the caller logs that the cap was hit. */
export const notionTodayPageCap = 6;

/** Jobs whose schedule starts in the last 30 days. Read only. No page is created or updated. */
export async function notionTodayRows(today: string, fetchImpl: typeof fetch = fetch, env: object = process.env): Promise<{ rows: TodayRow[]; capped: boolean }> {
  const secret = (env as { NOTION_TOKEN?: string }).NOTION_TOKEN?.trim() ?? "";
  if (!secret) return { rows: [], capped: false };
  const start = shiftDay(today, -30);
  const rows: TodayRow[] = [];
  let capped = false;
  for (const business of ["emoro", "emporo"] as const) {
    const addressName = business === "emoro" ? "Property Address (rollup)" : "Address Rollup";
    let cursor = "";
    for (let page = 0; page < notionTodayPageCap; page += 1) {
      const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${platformSources[business].jobs}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": "2025-09-03" },
        body: JSON.stringify({
          page_size: 100,
          filter: { property: "Scheduled Date", date: { on_or_after: start } },
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) break;
      const json = (await response.json()) as { results?: { id?: unknown; created_time?: unknown; properties?: Record<string, unknown> }[]; has_more?: unknown; next_cursor?: unknown };
      for (const item of json.results ?? []) {
        if (typeof item.id !== "string") continue;
        const properties = item.properties ?? {};
        rows.push({
          id: item.id,
          business,
          title: plain(properties.Job),
          address: rollupText(properties[addressName]),
          status: selectName(properties.Status),
          scheduled_at: dateStart(properties["Scheduled Date"]),
          scheduled_end: dateEnd(properties["Scheduled Date"]),
          phones: rollupText(properties["Contact Phone"]),
          createdAt: typeof item.created_time === "string" ? item.created_time : "",
        });
      }
      cursor = json.has_more === true && typeof json.next_cursor === "string" ? json.next_cursor : "";
      if (!cursor) break;
      if (page === notionTodayPageCap - 1) {
        capped = true;
        console.warn(`Notion today list hit the page cap (${notionTodayPageCap} pages) for ${business}. Some jobs were not read.`);
      }
    }
  }
  return { rows, capped };
}

/** A Make row is a test job when its title or address starts with test. Phones are not on that payload. */
export function makeJobIsTest(job: TodayJob): boolean {
  return isJobsTodayTest({ title: job.title, address: job.address, phones: [] });
}

/** Real Make jobs the native list does not already have, by id or by the same address. Test jobs are left out. */
export function addMissingMakeJobs(nativeJobs: readonly TodayJob[], makeJobs: readonly TodayJob[]): TodayJob[] {
  const ids = new Set(nativeJobs.map((job) => `${job.business}:${sameJob(job.jobId)}`));
  const addresses = new Set(nativeJobs.map((job) => `${job.business}:${job.address.trim().toLowerCase()}`).filter((item) => !item.endsWith(":")));
  const extra = makeJobs.filter((job) => {
    if (makeJobIsTest(job)) return false;
    if (ids.has(`${job.business}:${sameJob(job.jobId)}`)) return false;
    const address = `${job.business}:${job.address.trim().toLowerCase()}`;
    return !addresses.has(address);
  }).map((job) => ({ ...job, source: "make" as const }));
  return orderTodayJobs([...nativeJobs, ...extra]);
}

/** Real jobs from Make, test jobs from the copy database. Matching ids and test-titled Make rows are dropped. */
export function combineTodayLists(makeJobs: readonly TodayJob[], nativeJobs: readonly TodayJob[]): TodayJob[] {
  const nativeKeys = new Set(nativeJobs.map((job) => `${job.business}:${job.jobId}`));
  const real = makeJobs.filter((job) => !makeJobIsTest(job) && !nativeKeys.has(`${job.business}:${job.jobId}`));
  return orderTodayJobs([...real, ...nativeJobs]);
}

export type TodayList = { ok: true; date: string; jobs: TodayJob[]; message?: string };

const makeDown: JobsError = { ok: false, error: "upstream", message: "The server did not reply. Try again." };

/** In registered mode Today's list derives from exactly the same verified
 * whole job selection. Make is not allowed to resurrect a stale promoted row.
 * Preserve the existing multi-day window and test filtering. */
export async function n2TodayFromAuthority(query:Query,now:Date,testOnly:boolean):Promise<TodayList>{
 const selected=await loadN2RoutedJobs(query);
 const db=await loadTodayRows(query);
 const byId=new Map(db.map(r=>[sameJob(r.id),r]));
 const rows=selected.map(job=>{
  const prior=byId.get(sameJob(job.jobId));
  return {id:job.jobId,business:job.business,title:job.title,address:job.address,status:job.status,scheduled_at:job.scheduled,scheduled_end:job.scheduledEnd??"",phones:prior?.business===job.business?[prior.phones,job.tenantPhone].filter(Boolean).join(","):job.tenantPhone??""};
 });
 const today=melbourneToday(now);
 return {ok:true,date:today,jobs:todayJobsFromRows(rows,today,testOnly)};
}
/** The copy-database list. A real list also reads Notion and does not write either one. It does not call Make. */
export async function listNativeJobsToday(
  now = new Date(),
  testOnly = true,
  notion: (today: string) => Promise<{ rows: TodayRow[]; capped: boolean }> = (today) => notionTodayRows(today),
): Promise<{ status: number; body: TodayList | JobsError }> {
  const today = melbourneToday(now);
  try{const n2=await openN2AggregateRuntime();if(n2)return {status:200,body:await n2TodayFromAuthority(n2,now,testOnly)}}catch{return {status:503,body:{ok:false,error:"upstream",message:"Today’s job data could not be verified."}}}
  if (neonOnlyOn()) return {status:503,body:{ok:false,error:"upstream",message:"Today’s authoritative job data is unavailable."}};
  const opened = await openBillingQuery();
  let rows: TodayRow[] = [];
  let copyFailed = !opened;
  let refused = false;
  if (opened) {
    try {
      assertShadowBranch(opened.branch);
      rows = await loadTodayRows(opened.query);
    } catch (error) {
      copyFailed = true;
      refused = error instanceof Error && /refus/i.test(error.message);
    }
  }
  if (testOnly && refused) return { status: 503, body: { ok: false, error: "upstream", message: "Refusing to read this database." } };
  if (testOnly && !opened) return { status: 503, body: { ok: false, error: "upstream", message: "The test database is not connected." } };
  if (testOnly && copyFailed) return { status: 502, body: { ok: false, error: "upstream", message: "Today's jobs could not be read." } };
  const neonPrimary = neonPrimaryOn();
  const read = testOnly ? { rows: [] as TodayRow[], capped: false } : await notion(today).catch(() => ({ rows: [] as TodayRow[], capped: false }));
  const live = read.rows;
  if (copyFailed && live.length === 0) {
    return { status: 503, body: { ok: false, error: "upstream", message: refused ? "Refusing to read this database." : "Today's jobs could not be read." } };
  }
  const copyJobs = todayJobsFromRows(rows, today, testOnly);
  const merged = neonPrimary && !testOnly ? mergeTodayRowsByCutoff(rows, live) : mergeTodayRows(rows, live);
  const jobs = todayJobsFromRows(merged, today, testOnly);
  const added = jobs.some((job) => !copyJobs.some((item) => sameJob(item.jobId) === sameJob(job.jobId)));
  const message = copyFailed ? "The copy database could not be read. These jobs were read from Notion." : added ? "Some of today's jobs were read from Notion because the copy is behind." : "";
  return { status: 200, body: { ok: true, date: today, jobs, ...(message ? { message } : {}) } };
}

/** Flag-on list: Make keeps the real jobs, the copy database supplies the test jobs. A Make failure still returns the test jobs. */
export async function listJobsToday(
  now = new Date(),
  load: {
    native?: () => Promise<{ status: number; body: { ok: true; date: string; jobs: TodayJob[] } | JobsError }>;
    make?: () => Promise<JobsResult<{ ok: true; date: string; jobs: TodayJob[] }>>;
    includeReal?: boolean;
    record?: (day: string, diffs: TodayDiff[]) => Promise<void>;
  } = {},
): Promise<{ status: number; body: TodayList | JobsError }> {
  try{const n2=await openN2AggregateRuntime();if(n2)return {status:200,body:await n2TodayFromAuthority(n2,now,false)}}catch{return {status:503,body:{ok:false,error:"upstream",message:"Today’s job data could not be verified."}}}
  if (neonOnlyOn()) return {status:503,body:{ok:false,error:"upstream",message:"Today’s authoritative job data is unavailable."}};
  const includeReal = load.includeReal === true || realSwitchOn(process.env, "jobsToday");
  if (includeReal) {
    const [native, make] = await Promise.all([
      (load.native ?? (() => listNativeJobsToday(now, false)))().catch(() => ({ status: 502, body: { ok: false as const, error: "upstream" as const, message: "Today's jobs could not be read." } })),
      (load.make ?? (() => listToday()))().catch(() => ({ status: 502, body: makeDown })),
    ]);
    const nativeJobs = native.body.ok ? native.body.jobs : [];
    const makeJobs = make.body.ok ? make.body.jobs : [];
    const day = (native.body.ok ? native.body.date : "") || (make.body.ok ? make.body.date : "") || melbourneToday(now);
    const diffs = make.body.ok ? todayDiffs(nativeJobs, makeJobs) : [];
    const fallback = nativeJobs.length === 0 && makeJobs.length > 0;
    if (fallback) diffs.push({ kind: "fallback", business: "", jobId: "", address: "", nativeValue: native.body.ok ? "empty" : native.body.message, makeValue: String(makeJobs.length) });
    if (!make.body.ok) diffs.push({ kind: "shadow-failed", business: "", jobId: "", address: "", nativeValue: "", makeValue: make.body.message });
    await (load.record ?? ((date, rows) => saveTodayDiffs(date, rows)))(day, diffs).catch(() => undefined);
    if (fallback && make.body.ok) {
      return { status: 200, body: { ok: true, date: day, jobs: makeJobs.map((job) => ({ ...job, source: "make" as const })), message: "The native list was empty, so today's jobs came from the existing list." } };
    }
    if (native.body.ok) {
      return { status: 200, body: { ...native.body, jobs: addMissingMakeJobs(nativeJobs, makeJobs) } };
    }
    return { status: native.status, body: native.body };
  }
  const [native, make] = await Promise.all([
    (load.native ?? (() => listNativeJobsToday(now)))().catch(() => ({ status: 502, body: { ok: false as const, error: "upstream", message: "Today's jobs could not be read." } })),
    (load.make ?? (() => listToday()))().catch(() => ({ status: 502, body: makeDown })),
  ]);
  if (native.body.ok && make.body.ok) {
    const date = make.body.date || native.body.date;
    return { status: 200, body: { ok: true, date, jobs: combineTodayLists(make.body.jobs, native.body.jobs) } };
  }
  if (native.body.ok) {
    const message = make.body.ok ? "" : make.body.message;
    return { status: 200, body: { ok: true, date: native.body.date, jobs: native.body.jobs, ...(message ? { message } : {}) } };
  }
  if (make.body.ok) {
    const message = native.body.ok ? "" : native.body.message;
    return { status: 200, body: { ok: true, date: make.body.date || melbourneToday(now), jobs: combineTodayLists(make.body.jobs, []), ...(message ? { message } : {}) } };
  }
  return { status: make.status || 502, body: make.body };
}
