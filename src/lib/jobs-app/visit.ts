import { isBusiness, type Business } from "@/lib/jobs-app/types";

const KEY = "oro.jobs.visit.v1";

export type ActiveVisit = {
  business: Business;
  jobId: string;
  title: string;
  address: string;
  departedAt: string;
};

export function loadVisit(): ActiveVisit | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveVisit>;
    if (parsed.business !== "emoro" && parsed.business !== "emporo") return null;
    if (typeof parsed.jobId !== "string" || !parsed.jobId || typeof parsed.title !== "string" || !parsed.title) return null;
    return {
      business: parsed.business,
      jobId: parsed.jobId.slice(0, 120),
      title: parsed.title.slice(0, 200),
      address: typeof parsed.address === "string" ? parsed.address.slice(0, 300) : "",
      departedAt: typeof parsed.departedAt === "string" ? parsed.departedAt.slice(0, 80) : "",
    };
  } catch {
    return null;
  }
}

export function saveVisit(visit: ActiveVisit): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(visit)); } catch { /* current session can still use the returned visit */ }
}

export function clearVisit(): void {
  try { window.localStorage.removeItem(KEY); } catch { /* blocked local storage must not undo recorded work */ }
}

/** Finishing or clearing one job must not clear a newer visit in another tab. */
export function clearVisitIfMatches(target: { jobId: string; business: Business } | null): void {
  const current = loadVisit();
  if (target && current && current.business === target.business && sameJobId(current.jobId,target.jobId)) clearVisit();
}

/** Notion ids are compared with the dashes removed, the same way Depart and Photos do. */
export function plainJobId(id: string): string {
  return id.replace(/-/g, "");
}

export function sameJobId(left: string, right: string): boolean {
  const a = plainJobId(left);
  const b = plainJobId(right);
  return a.length > 0 && a === b;
}

function melbourneDateKey(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

/** True when the departure falls on today's calendar day in Melbourne. A blank or unreadable time is not today. */
export function visitDepartedToday(departedAt: string, now = new Date()): boolean {
  const date = new Date(departedAt);
  if (!departedAt.trim() || Number.isNaN(date.getTime())) return false;
  return melbourneDateKey(date) === melbourneDateKey(now);
}

/** A Melbourne calendar date, for example 5 Dec 2026. */
export function visitDepartedLabel(departedAt: string): string {
  const date = new Date(departedAt);
  if (!departedAt.trim() || Number.isNaN(date.getTime())) return "an earlier day";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export type LeaveVisitState = "none" | "mismatch" | "stale" | "checklist";

/** A named job ignores a stored visit for a different job. An unnamed Leave page keeps that visit. */
export function leaveVisitForRequest<T extends { jobId: string; business?: string }>(visit: T | null, requestedJob: string, requestedBusiness = ""): T | null {
  if (!visit) return null;
  const requested = plainJobId(requestedJob);
  if (requested && plainJobId(visit.jobId) !== requested) return null;
  if (isBusiness(requestedBusiness) && visit.business !== requestedBusiness) return null;
  return visit;
}

/**
 * Which Leave screen to show.
 * A named job uses that job only. Another stored visit does not block it.
 * An unnamed page keeps the stored visit, including the stale continue-or-switch choice.
 */
export function leaveVisitState(input: {
  visit: { jobId: string; departedAt: string; business?: string } | null;
  requestedJob: string;
  requestedBusiness?: string;
  continuedStale: boolean;
  now?: Date;
}): LeaveVisitState {
  const visit = leaveVisitForRequest(input.visit, input.requestedJob, input.requestedBusiness);
  if (!visit) return "none";
  if (!input.continuedStale && !visitDepartedToday(visit.departedAt, input.now ?? new Date())) return "stale";
  return "checklist";
}

export function formatMelbourne(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
