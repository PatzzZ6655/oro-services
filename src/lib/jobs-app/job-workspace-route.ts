import type { Business } from "./types";

export type JobOrigin = "today" | "workbench" | "review" | "list" | "quotes" | "invoices";
export type JobWorkspaceSection = "work" | "documents" | "contacts";
const returnPaths: Record<JobOrigin, string> = {
  today: "/jobs",
  workbench: "/jobs/workbench",
  review: "/jobs/workbench?tab=review",
  list: "/jobs/list",
  quotes: "/jobs/quotes",
  invoices: "/jobs/invoices",
};

/** A known return route, never an arbitrary redirect or a guessed brand. */
export function jobWorkspaceBack(origin: string | null, business?: Business): string {
  const base = origin && Object.hasOwn(returnPaths, origin) ? returnPaths[origin as JobOrigin] : returnPaths.today;
  if ((origin === "list" || origin === "quotes" || origin === "invoices") && (business === "emoro" || business === "emporo")) return `${base}?business=${business}`;
  return base;
}

export function jobWorkspaceInitialSection(origin: string | null): JobWorkspaceSection {
  return origin === "quotes" || origin === "invoices" ? "documents" : "work";
}

export function jobWorkspaceHref(jobId: string, business: Business, origin: JobOrigin): string {
  if (!jobId.trim() || (business !== "emoro" && business !== "emporo")) return "";
  return `/jobs/job/${encodeURIComponent(jobId)}?business=${business}&from=${origin}`;
}
