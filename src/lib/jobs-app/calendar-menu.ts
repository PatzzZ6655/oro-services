import { mapsHref } from "@/lib/jobs-app/address";
import { photosHref, type PhotoTag } from "@/lib/jobs-app/photo-tag";

export const calendarHoldMs = 480;
export const calendarMovePx = 10;

export type CalendarMenuJob = {
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  title: string;
};

export type CalendarMenuActionId = "maps" | "copy" | "sms" | "depart" | "leave" | "before" | "after";

export type CalendarMenuAction = {
  id: CalendarMenuActionId;
  label: string;
  hint: "calendarNavigate" | "calendarCopy" | "openSms" | "openDepart" | "openLeave" | "calendarPhotoBefore" | "calendarPhotoAfter";
  href: string;
};

export function calendarMoved(dx: number, dy: number, limit = calendarMovePx): boolean {
  return Math.hypot(dx, dy) > limit;
}

export function calendarJobFromHref(href: string): { jobId: string; business: "emoro" | "emporo" } | null {
  const match = href.match(/\/jobs\/job\/([^?]+)\?business=(emoro|emporo)/);
  if (!match) return null;
  const jobId = decodeURIComponent(match[1] ?? "").replace(/-/g, "").trim();
  if (!jobId) return null;
  return { jobId, business: match[2] as "emoro" | "emporo" };
}

export function calendarMenuJob(input: {
  jobHref?: string;
  jobId?: string;
  business?: string;
  address?: string;
  title?: string;
}): CalendarMenuJob | null {
  const fromHref = input.jobHref ? calendarJobFromHref(input.jobHref) : null;
  const business = fromHref?.business ?? (input.business === "emporo" || input.business === "emoro" ? input.business : "");
  const jobId = (fromHref?.jobId || (input.jobId ?? "").replace(/-/g, "")).trim();
  if (!jobId || (business !== "emoro" && business !== "emporo")) return null;
  const address = (input.address ?? "").trim();
  const title = (input.title ?? "").trim() || address || "Job";
  return { jobId, business, address, title };
}

function jobQuery(job: CalendarMenuJob): string {
  return `job=${encodeURIComponent(job.jobId)}&business=${encodeURIComponent(job.business)}`;
}

export function calendarMenuHref(action: Exclude<CalendarMenuActionId, "copy">, job: CalendarMenuJob): string {
  if (action === "maps") return job.address ? mapsHref(job.address) : "";
  if (action === "sms") return `/sms?${jobQuery(job)}`;
  if (action === "depart") return `/jobs/depart?${jobQuery(job)}`;
  if (action === "leave") return `/jobs/leave?${jobQuery(job)}`;
  const tag: PhotoTag = action === "after" ? "after" : "before";
  return photosHref(job.jobId, tag);
}

export function calendarMenuActions(job: CalendarMenuJob): CalendarMenuAction[] {
  return [
    { id: "maps", label: "Navigate (Maps)", hint: "calendarNavigate", href: calendarMenuHref("maps", job) },
    { id: "copy", label: "Copy address", hint: "calendarCopy", href: "" },
    { id: "sms", label: "SMS", hint: "openSms", href: calendarMenuHref("sms", job) },
    { id: "depart", label: "Depart", hint: "openDepart", href: calendarMenuHref("depart", job) },
    { id: "leave", label: "Leave", hint: "openLeave", href: calendarMenuHref("leave", job) },
    { id: "before", label: "Take photo Before", hint: "calendarPhotoBefore", href: calendarMenuHref("before", job) },
    { id: "after", label: "Take photo After", hint: "calendarPhotoAfter", href: calendarMenuHref("after", job) },
  ];
}
