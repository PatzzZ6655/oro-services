import { mapStatus } from "@/lib/job-status/map";
import { suggestTemplates } from "@/lib/sms-templates";

/** Leave opens SMS reply on this job. An empty job stays on the picker. */
export function leaveSmsReplyHref(jobId: string, business: string): string {
  const id = jobId.trim();
  if (!id) return "/internal/sms-reply";
  const params = new URLSearchParams();
  params.set("job", id);
  if (business === "emoro" || business === "emporo") params.set("business", business);
  return `/internal/sms-reply?${params.toString()}`;
}

/** The listed job for this link, or null when the id or business does not match. */
export function pickLinkedSmsJob<T extends { jobId: string; business: string }>(jobs: readonly T[], jobId: string, business: string): T | null {
  const wanted = jobId.replace(/-/g, "").toLowerCase();
  if (!wanted) return null;
  const matches = jobs.filter((job) => job.jobId.replace(/-/g, "").toLowerCase() === wanted);
  if (business === "emoro" || business === "emporo") return matches.find((job) => job.business === business) ?? null;
  return matches.length === 1 ? matches[0] : null;
}

/** The first status message, filled in when SMS reply is opened on a job. */
export function statusSmsDefault(status: string): { id: string; variant: string } | null {
  return suggestTemplates(status)[0] ?? null;
}

/** Finished and completed jobs do not ask to record a departure. */
export function leaveDepartCatchHidden(status: string): boolean {
  const main = mapStatus(status)?.main;
  return main === "finished" || main === "complete";
}
