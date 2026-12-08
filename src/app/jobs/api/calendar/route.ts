import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { calendarViewEnabled, cardsFromRows, googleCards, loadUnscheduled, loadVisitRows } from "@/lib/jobs-app/calendar-feed";
import { melbourneWeatherUrl, readWeather } from "@/lib/jobs-app/calendar-phase2";
import { applyBooking } from "@/lib/job-status/booking-apply";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { readGoogleEvents } from "@/lib/platform/calendar/read";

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
  const url = new URL(request.url);
  const from = url.searchParams.get("from") || new Date().toISOString();
  const to = url.searchParams.get("to") || new Date(Date.now() + 21 * 86400000).toISOString();
  const fromDay = shiftDay(melbourneDay(from), -1);
  const toDay = shiftDay(melbourneDay(to), 1);
  let rows: Awaited<ReturnType<typeof loadVisitRows>> = [];
  try {
    rows = await loadVisitRows(opened.query, fromDay, toDay);
  } catch {
    return jobsJson({ enabled: true, visits: [], google: [], googleError: "Visits could not be read." });
  }
  // true keeps the grid on the TEST phone. Real jobs stay in `visits` so their Google copies are hidden. Pass false when real jobs are approved.
  const { visits, cards } = cardsFromRows(rows, true);
  const tray = await loadUnscheduled(opened.query, true).catch(() => []);
  const weather = await loadWeather();
  const google = await readGoogleEvents({ timeMin: from, timeMax: to });
  if (google === "unavailable") {
    return jobsJson({ enabled: true, visits: cards, google: [], unscheduled: tray, weather, googleError: "Google Calendar could not be read." });
  }
  return jobsJson({ enabled: true, visits: cards, google: googleCards(visits, google), unscheduled: tray, weather, googleError: "" });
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

/** Books a tray job onto a day through the existing booking path. Nothing is sent to a tenant. */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  if (!calendarViewEnabled()) return jobsJson({ ok: false, message: "Calendar view is off." }, 403);
  const body = (await request.json().catch(() => null)) as { jobId?: unknown; business?: unknown; date?: unknown; time?: unknown; phone?: unknown; address?: unknown; status?: unknown } | null;
  const business = body?.business;
  const jobId = cleanJobId(body?.jobId);
  const date = typeof body?.date === "string" ? body.date.trim() : "";
  const time = typeof body?.time === "string" && /^\d{2}:\d{2}$/.test(body.time) ? body.time : "09:00";
  if (!isBusiness(business) || !jobId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return jobsJson({ ok: false, message: "Choose a job and a day." }, 400);
  }
  const opened = await openChaseQuery();
  if ("note" in opened) return jobsJson({ ok: false, message: opened.note }, 503);
  const user = await currentUser().catch(() => null);
  const saved = await applyBooking({
    query: opened.query,
    jobId,
    business,
    action: "book",
    date,
    time,
    notify: false,
    phone: typeof body?.phone === "string" ? body.phone : "",
    currentStatus: typeof body?.status === "string" ? body.status : "",
    address: typeof body?.address === "string" ? body.address : "",
    tenantName: "",
    tenantEmail: "",
    pmEmail: "",
    actor: user?.email || "calendar",
  });
  return jobsJson({ ok: saved.ok, message: saved.message, mailed: saved.mailed }, saved.ok ? 200 : 400);
}
