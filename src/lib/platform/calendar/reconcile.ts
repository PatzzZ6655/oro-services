import {workflowFenceInstalled,legacyWorkflowHeld} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarJob } from "@/lib/platform/cutover/n2-runtime";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { addCalendarDays, melbourneDate, resolveClaim, visitInWindow } from "@/lib/platform/calendar/claim";
import { makeCalendarDescription, saveCalendarNotion, type CalendarNotionFailure } from "@/lib/platform/calendar/notion";
import { applyCalendarPlan, calendarOAuthClient, calendarSyncEnabled, realCalendarEventId } from "@/lib/platform/calendar/write";
import { addHours, scheduleCalendars, scheduleColors } from "@/lib/platform/automations/flows";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";
import { neonOnlyOn, notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

export type CalendarPlanItem = {
  jobId: string;
  address: string;
  company: string;
  scheduled: string;
  action: "would_create" | "would_update" | "would_claim";
  eventId: string;
  title: string;
  reason: string;
  test: boolean;
};

export type CalendarReconcile = {
  dryRun: boolean;
  wrote: boolean;
  wouldCreate: number;
  wouldUpdate: number;
  wouldClaim: number;
  created: number;
  updated: number;
  claimed: number;
  items: CalendarPlanItem[];
  testJobs: CalendarPlanItem[];
  notionFailures: CalendarNotionFailure[];
  historicalHolds?: number;
  writeEnabled: boolean;
  failedWrites: number;
  skippedWrites: number;
};

type JobRow = {
  notion_id: string;
  business: string | null;
  address: string | null;
  scheduled_at: string | null;
  priority: string | null;
  google_calendar_event_id: string | null;
  phones: string | null;
  names: string | null;
};

const pageSize = 20;

const jobSql = `SELECT j.notion_id, j.business, j.address, j.scheduled_at, j.priority, j.google_calendar_event_id,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS phones,
      COALESCE((SELECT string_agg(COALESCE(t.name, ''), ', ') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS names
    FROM platform.jobs j
    WHERE substring(COALESCE(j.scheduled_at, '') from 1 for 10) >= $1
      AND substring(COALESCE(j.scheduled_at, '') from 1 for 10) <= $2
      AND ${SQL_JOB_EXCLUDE_STAGE2C_J}
    ORDER BY j.scheduled_at, j.notion_id
    LIMIT $3 OFFSET $4`;

async function calendarToken(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = env.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refreshToken) return "";
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { access_token?: unknown };
  return typeof json.access_token === "string" ? json.access_token : "";
}

function empty(dryRun: boolean): CalendarReconcile {
  return { dryRun, wrote: false, wouldCreate: 0, wouldUpdate: 0, wouldClaim: 0, created: 0, updated: 0, claimed: 0, items: [], testJobs: [], notionFailures: [], writeEnabled: false, failedWrites: 0, skippedWrites: 0 };
}

function companyName(business: string): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

/** Creates or updates real-job events from the copied Scheduled Date. A dry run only counts. */
export async function reconcileRealCalendars(input: {
  dryRun: boolean;
  branch: string;
  query: Query;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: Date;
  alert?: (text: string) => Promise<boolean>;
}): Promise<CalendarReconcile> {
  const report = empty(input.dryRun);
  if (input.branch === productionBranchId || input.branch.includes(productionBranchId) || input.branch !== testBranchId) return report;
  const env = input.env ?? process.env;
  const n2=await openN2Runtime(input.query,env);
  const workflowFence=await workflowFenceInstalled(input.query,env);
  const fetchImpl = input.fetchImpl ?? fetch;
  const today = melbourneDate(input.now);
  const until = addCalendarDays(today, 14);
  const rows: JobRow[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const strict=notionExitGuardOn(env);
    const sql=strict?jobSql.replace("WHERE substring","WHERE coalesce(j.inactive,false)=false AND j.business IN ('emoro','emporo') AND substring"):jobSql;
    const page = strict?await input.query<JobRow>(sql,[today,until,pageSize,offset]):await input.query<JobRow>(sql, [today, until, pageSize, offset]).catch(() => []);
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  const due = rows.filter((row) => visitInWindow((row.scheduled_at ?? "").slice(0, 10), today));
  const real = due.filter((row) => !isTestJob(row.phones ?? ""));
  const token = real.some((row) => !realCalendarEventId(row.google_calendar_event_id ?? "")) ? await calendarToken(env, fetchImpl) : "";
  const writes = !input.dryRun && realSwitchOn(env, "calendar");
  report.writeEnabled = writes && calendarSyncEnabled(env);
  for (const row of due) {
    if(workflowFence&&await legacyWorkflowHeld(input.query,row.notion_id)){report.historicalHolds=(report.historicalHolds??0)+1;continue;}
    if(n2){try{await assertN2CalendarJob(n2,{jobId:row.notion_id,business:row.business==="emoro"||row.business==="emporo"?row.business:undefined})}catch{report.historicalHolds=(report.historicalHolds??0)+1;continue}}
    const testJob = isTestJob(row.phones ?? "");
    const business = row.business === "emporo" ? "emporo" : "emoro";
    const calendar = business === "emporo" ? scheduleCalendars.emporo : scheduleCalendars.emoro;
    const start = row.scheduled_at ?? "";
    const stored = realCalendarEventId(row.google_calendar_event_id ?? "");
    let decision: CalendarPlanItem["action"] = stored ? "would_update" : "would_create";
    let eventId = stored;
    let title = "";
    let claimed = false;
    let reason = stored ? "This job already has a calendar event." : "No matching event was found.";
    if (!stored && token && !testJob) {
      const resolved = await resolveClaim({
        calendarId: calendar,
        eventId: "",
        address: row.address ?? "",
        start,
        allDay: !start.includes("T"),
        token,
        fetchImpl,
      });
      if (resolved !== "error" && resolved.eventId) {
        decision = "would_claim";
        eventId = resolved.eventId;
        title = resolved.title;
        claimed = true;
        reason = "An event at this address starts within 15 minutes.";
      }
    }
    if (testJob) reason = "Test job. Shown on the dry run only.";
    const item: CalendarPlanItem = {
      jobId: row.notion_id,
      address: row.address ?? "",
      company: companyName(business),
      scheduled: start,
      action: decision,
      eventId,
      title,
      reason,
      test: testJob,
    };
    if (testJob) {
      if (input.dryRun) report.testJobs.push(item);
      continue;
    }
    if (input.dryRun) report.items.push(item);
    if (decision === "would_update") report.wouldUpdate += 1;
    else if (decision === "would_claim") report.wouldClaim += 1;
    else report.wouldCreate += 1;
    if (!writes) continue;
    const name = (row.names ?? "").split(",")[0]?.trim() ?? "";
    const phone = (row.phones ?? "").split(",")[0]?.trim() ?? "";
    const written = await applyCalendarPlan({
      action: eventId ? "update" : "create",
      calendar,
      ...(eventId ? { event: eventId, keepStyle: "1" } : {}),
      summary: `${row.address ?? ""}_${eventId ? "Schedule Updated" : "Schedule Created"}`,
      location: row.address ?? "",
      start,
      end: addHours(start, 1),
      description: makeCalendarDescription(name, phone, row.priority ?? ""),
      ...(eventId ? {} : { colorId: scheduleColors[business] }),
      phone,
    }, fetchImpl, env,input.query,{jobId:row.notion_id,business});
    if (written.action === "skipped") { report.skippedWrites += 1; continue; }
    if (!written.eventId || written.action === "failed") { report.failedWrites += 1; continue; }
    report.wrote = true;
    if (written.action === "insert") report.created += 1;
    else if (claimed) report.claimed += 1;
    else report.updated += 1;
    try {
      await input.query(`UPDATE platform.jobs SET google_calendar_event_id = $2 WHERE notion_id = $1`, [row.notion_id, written.eventId]);
      await input.query(`UPDATE platform.job_visits SET event_id = $2 WHERE job_id = $1 AND position = 1`, [row.notion_id, written.eventId]);
    } catch {
      console.info("Calendar reconcile: the copy did not store a calendar event.");
      report.notionFailures.push({ jobId: row.notion_id, address: row.address ?? "", eventId: written.eventId, reason: "The copy did not store the calendar event." });
      continue;
    }
    if (neonOnlyOn(env)) continue;
    const saved = await saveCalendarNotion({
      jobId: row.notion_id,
      address: row.address ?? "",
      eventId: written.eventId,
      fetchImpl,
      token: env.NOTION_TOKEN,
      alert: input.alert,
    });
    if (saved.failure) report.notionFailures.push(saved.failure);
  }
  return report;
}
