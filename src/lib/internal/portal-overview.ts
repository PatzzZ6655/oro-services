import { deskMainOf, deskMainOrder } from "@/lib/jobs-app/desk-list";
import type { MainStatus } from "@/lib/job-status/map";

export type PortalJob = { address: string; title: string; status: string; scheduled: string };

export type PortalVisit = { address: string; when: string };

export type PortalOverview = {
  ok: boolean;
  today: string;
  counts: Record<MainStatus, number>;
  visits: { count: number; next: PortalVisit | null };
};

export function emptyDeskCounts(): Record<MainStatus, number> {
  return { new: 0, contacting: 0, quoting: 0, in_progress: 0, finished: 0, invoicing: 0, complete: 0, closed: 0 };
}

/** Melbourne clock when the schedule has a time. A date-only value is all day. */
export function portalVisitWhen(scheduled: string): string {
  if (!scheduled.includes("T")) return "All day";
  const date = new Date(scheduled);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    hour: "numeric",
    minute: "2-digit",
  }).format(date).replace(/\s+/g, " ").toLowerCase();
}

/** Counts use the desktop list's main status. Today's visits are jobs whose schedule starts today. Read only. */
export function buildPortalOverview(jobs: readonly PortalJob[], today: string, ok: boolean): PortalOverview {
  const counts = emptyDeskCounts();
  const visits: { address: string; scheduled: string }[] = [];
  for (const job of jobs) {
    const main = deskMainOf(job.status);
    if (main) counts[main] += 1;
    const start = job.scheduled.trim();
    if (start.slice(0, 10) === today) {
      visits.push({ address: job.address.trim() || job.title.trim() || "No address", scheduled: start });
    }
  }
  visits.sort((left, right) => left.scheduled.localeCompare(right.scheduled) || left.address.localeCompare(right.address));
  const next = visits[0];
  return {
    ok,
    today,
    counts,
    visits: {
      count: visits.length,
      next: next ? { address: next.address, when: portalVisitWhen(next.scheduled) } : null,
    },
  };
}

export function portalCountEntries(counts: Record<MainStatus, number>): { id: MainStatus; count: number }[] {
  return deskMainOrder.map((id) => ({ id, count: counts[id] }));
}
