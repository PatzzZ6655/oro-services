import type { Query } from "@/lib/jobs/queries";
import type { Business, JobsError, JobsResult, TodayJob } from "@/lib/jobs-app/types";
import { listToday } from "@/lib/jobs-app/webhooks";
import { isTestJob } from "@/lib/platform/test-job";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";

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
};

/** Emoro first, then Emporo. Inside each brand, the earliest start comes first. */
export function orderTodayJobs(jobs: readonly TodayJob[]): TodayJob[] {
  const rank = (business: string) => (business === "emoro" ? 0 : 1);
  return [...jobs].sort((left, right) => rank(left.business) - rank(right.business) || left.scheduled.localeCompare(right.scheduled) || left.jobId.localeCompare(right.jobId));
}

export function todayJobsFromRows(rows: readonly TodayRow[], today: string): TodayJob[] {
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
    if (!isJobsTodayTest({ title, address, phones })) continue;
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
        || ',' || COALESCE(j.schedule_contact_phone, '') AS phones
    FROM platform.jobs j`;

export async function loadTodayRows(query: Query): Promise<TodayRow[]> {
  return query<TodayRow>(todaySql);
}

/** A Make row is a test job when its title or address starts with test. Phones are not on that payload. */
export function makeJobIsTest(job: TodayJob): boolean {
  return isJobsTodayTest({ title: job.title, address: job.address, phones: [] });
}

/** Real jobs from Make, test jobs from the copy database. Matching ids and test-titled Make rows are dropped. */
export function combineTodayLists(makeJobs: readonly TodayJob[], nativeJobs: readonly TodayJob[]): TodayJob[] {
  const nativeKeys = new Set(nativeJobs.map((job) => `${job.business}:${job.jobId}`));
  const real = makeJobs.filter((job) => !makeJobIsTest(job) && !nativeKeys.has(`${job.business}:${job.jobId}`));
  return orderTodayJobs([...real, ...nativeJobs]);
}

export type TodayList = { ok: true; date: string; jobs: TodayJob[]; message?: string };

const makeDown: JobsError = { ok: false, error: "upstream", message: "The server did not reply. Try again." };

/** The copy-database list. Does not call Make and does not send anything. */
export async function listNativeJobsToday(now = new Date()): Promise<{ status: number; body: { ok: true; date: string; jobs: TodayJob[] } | JobsError }> {
  const today = melbourneToday(now);
  const opened = await openBillingQuery();
  if (!opened) {
    return { status: 503, body: { ok: false, error: "upstream", message: "The test database is not connected." } };
  }
  try {
    assertShadowBranch(opened.branch);
  } catch {
    return { status: 503, body: { ok: false, error: "upstream", message: "Refusing to read this database." } };
  }
  try {
    const rows = await loadTodayRows(opened.query);
    return { status: 200, body: { ok: true, date: today, jobs: todayJobsFromRows(rows, today) } };
  } catch {
    return { status: 502, body: { ok: false, error: "upstream", message: "Today's jobs could not be read." } };
  }
}

/** Flag-on list: Make keeps the real jobs, the copy database supplies the test jobs. A Make failure still returns the test jobs. */
export async function listJobsToday(
  now = new Date(),
  load: {
    native?: () => Promise<{ status: number; body: { ok: true; date: string; jobs: TodayJob[] } | JobsError }>;
    make?: () => Promise<JobsResult<{ ok: true; date: string; jobs: TodayJob[] }>>;
  } = {},
): Promise<{ status: number; body: TodayList | JobsError }> {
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
