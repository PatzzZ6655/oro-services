import {loadWorkflowOverlay,workflowSurfaceKey,protectedWorkflowEvents} from "@/lib/platform/workflow/surface-overlay";
import type {WorkflowOverlay} from "@/lib/platform/workflow/surface-overlay";
import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { calendarViewEnabled, cardsFromRows, googleCards, loadUnscheduled, loadVisitRows } from "@/lib/jobs-app/calendar-feed";
import { melbourneWeatherUrl, readWeather } from "@/lib/jobs-app/calendar-phase2";
import { scheduleWasEmailed } from "@/lib/job-status/booking-apply";
import { nextSlotVisit, slotSituation, slotStatusLine, slotWhen } from "@/lib/job-status/slot-ask";
import { loadStoredVisits } from "@/lib/job-status/visit-for";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { loadJob } from "@/lib/jobs-app/job-record";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { readGoogleEvents } from "@/lib/platform/calendar/read";
import { plusHour, reminderCalendarId, writeOwnReminder, type ReminderCalendarKey } from "@/lib/platform/calendar/own-event";

function melbourneDay(value: string): string {
  const ms = Date.parse(value);
  const when = Number.isFinite(ms) ? new Date(ms) : new Date();
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(when);
}

function shiftDay(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  if (!calendarViewEnabled()) {
    return jobsJson({ enabled: false, visits: [], google: [], googleError: "" });
  }
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return jobsJson({ enabled: true, visits: [], google: [], googleError: "The copy database could not be read." });
  }
  let workflowOverlay:WorkflowOverlay;
  try{
    const session=await readJobsSession(jobsCookieValue(request));
    workflowOverlay=await loadWorkflowOverlay(session?.email??"",opened.query);
  }catch{return jobsJson({enabled:true,visits:[],google:[],googleError:"Workflow status could not be verified."},503);}
  const url = new URL(request.url);
  const slotJob = cleanJobId(url.searchParams.get("slot"));
  const slotBusiness = url.searchParams.get("business") ?? "";
  if (slotJob && isBusiness(slotBusiness)) {
    if(workflowOverlay.has(workflowSurfaceKey(slotBusiness,slotJob)))return jobsJson({ok:false,message:"Review the verified visit in the job workspace."},409);
    return jobsJson(await slotFacts(slotJob, slotBusiness));
  }
  const from = url.searchParams.get("from") || new Date().toISOString();
  const to = url.searchParams.get("to") || new Date(Date.now() + 21 * 86400000).toISOString();
  const fromDay = shiftDay(melbourneDay(from), -1);
  const toDay = shiftDay(melbourneDay(to), 1);
  let rows: Awaited<ReturnType<typeof loadVisitRows>> = [];
  try {
    rows = await loadVisitRows(opened.query, fromDay, toDay);
    try {
      const { loadContactMutesForJobs } = await import("@/lib/platform/contacts/mute-store");
      const { muteJobKey } = await import("@/lib/platform/contacts/mute");
      const mutes = await loadContactMutesForJobs(rows.map((row) => row.job_id), opened.query);
      rows = rows.map((row) => ({
        ...row,
        muted_phones: (mutes.get(muteJobKey(row.job_id)) ?? [])
          .filter((item) => item.kind === "phone")
          .map((item) => item.value)
          .join(","),
      }));
    } catch {
      /* A missing mute table still leaves the visit phones on the card. */
    }
  } catch {
    return jobsJson({ enabled: true, visits: [], google: [], googleError: "Visits could not be read." });
  }
  const protectedVisitIds=new Map<string,string>();
  rows=rows.flatMap(row=>{
    const key=workflowSurfaceKey(row.business,row.job_id);
    if(!workflowOverlay.has(key))return [row];
    const shown=workflowOverlay.get(key)?.visits.find(v=>v.id===row.visit_id);
    if(!shown)return [];
    protectedVisitIds.set(shown.id,shown.time);
    return [{...row,visit_date:shown.date,visit_time:shown.time,job_event:"",scheduled_end:""}];
  });
  const { visits, cards:rawCards } = cardsFromRows(rows, false);
  const cards=rawCards.map(c=>{const time=protectedVisitIds.get(c.id);return time!==undefined?{...c,workflowProtected:true,smsHref:"",...(time==="morning"||time==="afternoon"?{title:c.title+" · "+time}:{}),note:"Manage this visit in the job workspace."}:c;});
  const tray = (await loadUnscheduled(opened.query, false).catch(() => [])).filter(j=>!workflowOverlay.has(workflowSurfaceKey(j.business,j.id)));
  let heldEvents:Set<string>;
  try{heldEvents=await protectedWorkflowEvents(opened.query,workflowOverlay)}catch{return jobsJson({enabled:true,visits:cards,google:[],googleError:"Calendar event ownership could not be verified."},503);}
  const weather = await loadWeather();
  const google = await readGoogleEvents({ timeMin: from, timeMax: to });
  if (google === "unavailable") {
    return jobsJson({ enabled: true, visits: cards, google: [], unscheduled: tray, weather, holidays: [], googleError: "Google Calendar could not be read." });
  }
  return jobsJson({ enabled: true, visits: cards, google: googleCards(visits, google.events.filter(e=>!heldEvents.has(e.id))), unscheduled: tray, weather, holidays: google.holidays, googleError: "" });
}

async function slotFacts(jobId: string, business: "emoro" | "emporo") {
  const loaded = await loadJob(business, jobId).catch(() => null);
  const opened = await openChaseQuery().catch(() => ({ note: "The test database is not connected." }));
  const stored = "query" in opened ? await loadStoredVisits(opened.query, jobId).catch(() => ({ visits: [], columns: false })) : { visits: [], columns: false };
  const notified = "query" in opened ? await scheduleWasEmailed(opened.query, jobId).catch(() => false) : false;
  const visits = stored.visits.map((visit) => ({ date: visit.date, time: visit.time }));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const next = nextSlotVisit(visits, today);
  const situation = slotSituation(visits, notified);
  const { withJobMutes } = await import("@/lib/platform/contacts/mute-store");
  const contacts = loaded && loaded.ok ? await withJobMutes(loaded.job.jobId, loaded.job.contacts) : [];
  const tenant = contacts.find((contact) => contact.role === "tenant" && !contact.phoneMuted) ?? contacts.find((contact) => contact.role === "tenant");
  return {
    ok: true,
    situation,
    when: next ? slotWhen(next.date, next.time) : "",
    line: slotStatusLine(situation, next ? slotWhen(next.date, next.time) : ""),
    address: loaded && loaded.ok ? loaded.job.address : "",
    status: loaded && loaded.ok ? loaded.job.status : "",
    phone: tenant?.phoneMuted ? "" : (tenant?.phone ?? ""),
    tenantName: tenant?.name ?? "",
    tenantEmail: tenant?.emailMuted ? "" : (tenant?.email ?? ""),
    pmEmail: loaded && loaded.ok ? loaded.job.pmEmail : "",
  };
}

async function loadWeather(): Promise<{ day: string; label: string; high: number; low: number }[]> {
  try {
    const response = await fetch(melbourneWeatherUrl, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return [];
    return readWeather(await response.json());
  } catch {
    return [];
  }
}

/** Saves, moves, or deletes a private reminder. A job booking is not done here. */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  if (!calendarViewEnabled()) return jobsJson({ ok: false, message: "Calendar view is off." }, 403);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.mode !== "reminder") return jobsJson({ ok: false, message: "Choose what this time is before saving." }, 400);
  const calendar = body.calendar;
  const key: ReminderCalendarKey = calendar === "emoro" || calendar === "emporo" || calendar === "reminders" ? calendar : "reminders";
  if (!reminderCalendarId(key)) return jobsJson({ ok: false, message: "Choose a calendar." }, 400);
  const action = body.action === "delete" ? "delete" : body.action === "move" ? "move" : "save";
  const start = typeof body.start === "string" ? body.start : "09:00";
  const saved = await writeOwnReminder({
    action: action === "move" ? "save" : action,
    calendar: key,
    eventId: typeof body.eventId === "string" ? body.eventId : "",
    title: typeof body.title === "string" ? body.title : "Reminder",
    date: typeof body.date === "string" ? body.date : "",
    start,
    end: typeof body.end === "string" && body.end ? body.end : plusHour(start),
    note: typeof body.note === "string" ? body.note : "",
    address: typeof body.address === "string" ? body.address : "",
    jobId: cleanJobId(body.jobId) || "",
    business: isBusiness(body.business) ? body.business : "",
  });
  return jobsJson({ ok: saved.ok, message: saved.ok ? "Saved on the calendar. Nobody was notified." : saved.message, eventId: saved.ok ? saved.eventId : "" }, saved.ok ? 200 : 400);
}
