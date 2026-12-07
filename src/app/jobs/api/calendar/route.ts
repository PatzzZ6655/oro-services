import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { calendarViewEnabled, cardsFromRows, googleCards, loadVisitRows } from "@/lib/jobs-app/calendar-feed";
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
  const google = await readGoogleEvents({ timeMin: from, timeMax: to });
  if (google === "unavailable") {
    return jobsJson({ enabled: true, visits: cards, google: [], googleError: "Google Calendar could not be read." });
  }
  return jobsJson({ enabled: true, visits: cards, google: googleCards(visits, google), googleError: "" });
}
