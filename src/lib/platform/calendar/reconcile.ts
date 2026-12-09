import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { melbourneDate, resolveClaim, visitInWindow } from "@/lib/platform/calendar/claim";
import { makeCalendarDescription, writeCalendarNotion } from "@/lib/platform/calendar/notion";
import { applyCalendarPlan, calendarOAuthClient, realCalendarEventId } from "@/lib/platform/calendar/write";
import { addHours, scheduleCalendars, scheduleColors } from "@/lib/platform/automations/flows";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

export type CalendarReconcile = {
  dryRun: boolean;
  wrote: boolean;
  wouldCreate: number;
  wouldUpdate: number;
  wouldClaim: number;
  created: number;
  updated: number;
  claimed: number;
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

const jobSql = `SELECT j.notion_id, j.business, j.address, j.scheduled_at, j.priority, j.google_calendar_event_id,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS phones,
      COALESCE((SELECT string_agg(COALESCE(t.name, ''), ', ') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS names
    FROM platform.jobs j
    WHERE COALESCE(j.scheduled_at, '') <> ''
    ORDER BY j.scheduled_at
    LIMIT 20`;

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
  return { dryRun, wrote: false, wouldCreate: 0, wouldUpdate: 0, wouldClaim: 0, created: 0, updated: 0, claimed: 0 };
}

/** Creates or updates real-job events from the copied Scheduled Date. A dry run only counts. */
export async function reconcileRealCalendars(input: {
  dryRun: boolean;
  branch: string;
  query: Query;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<CalendarReconcile> {
  const report = empty(input.dryRun);
  if (input.branch === productionBranchId || input.branch.includes(productionBranchId) || input.branch !== testBranchId) return report;
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const today = melbourneDate(input.now);
  const rows = await input.query<JobRow>(jobSql).catch(() => []);
  const due = rows.filter((row) => {
    const day = (row.scheduled_at ?? "").slice(0, 10);
    return visitInWindow(day, today) && !isTestJob(row.phones ?? "");
  });
  const token = due.some((row) => !realCalendarEventId(row.google_calendar_event_id ?? "")) ? await calendarToken(env, fetchImpl) : "";
  const writes = !input.dryRun && realSwitchOn(env, "calendar");
  for (const row of due) {
    const business = row.business === "emporo" ? "emporo" : "emoro";
    const calendar = business === "emporo" ? scheduleCalendars.emporo : scheduleCalendars.emoro;
    const start = row.scheduled_at ?? "";
    const stored = realCalendarEventId(row.google_calendar_event_id ?? "");
    let decision: "would_update" | "would_claim" | "would_create" = stored ? "would_update" : "would_create";
    let eventId = stored;
    let claimed = false;
    if (!stored && token) {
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
        claimed = true;
      }
    }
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
    }, fetchImpl, env);
    if (!written.eventId || written.action === "failed" || written.action === "skipped") continue;
    report.wrote = true;
    if (written.action === "insert") report.created += 1;
    else if (claimed) report.claimed += 1;
    else report.updated += 1;
    await input.query(`UPDATE platform.jobs SET google_calendar_event_id = $2 WHERE notion_id = $1`, [row.notion_id, written.eventId]).catch(() => []);
    await input.query(`UPDATE platform.job_visits SET event_id = $2 WHERE job_id = $1 AND position = 1`, [row.notion_id, written.eventId]).catch(() => []);
    await writeCalendarNotion({ jobId: row.notion_id, eventId: written.eventId, fetchImpl }).catch(() => false);
  }
  return report;
}
