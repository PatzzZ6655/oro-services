import type { Business } from "@/lib/jobs-app/types";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Every other job still calls Make. */
export function nativeLeaveEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_LEAVE?: string }).PLATFORM_NATIVE_LEAVE === "1";
}

/** Native Leave only when the flag is on and a contact phone is 0430016655. */
export function nativeLeaveAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativeLeaveEnabled(env) && phones.some((phone) => isTestJob(phone));
}

export const jobCompleteOutcome = "Job complete";
export const returnVisitOutcome = "Return visit needed";
export const jobFinishStatus = "Mark as Job Finish";

export function leaveBrand(business: Business): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

export function leaveFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** Make drops the state and everything after it when the address contains " VIC ". */
export function leaveShortAddress(address: string): string {
  const at = address.indexOf(" VIC ");
  return at >= 0 ? address.slice(0, at) : address;
}

export function leaveOneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\\/g, "/").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Make's review URL for this company. Blank, or any value containing PASTE, is left out.
 * EMORO_REVIEW_LINK and EMPORO_REVIEW_LINK are the public Google review URLs.
 */
export function leaveReviewLink(business: Business, env: object = process.env): string {
  const record = env as { EMORO_REVIEW_LINK?: string; EMPORO_REVIEW_LINK?: string };
  const raw = business === "emporo" ? record.EMPORO_REVIEW_LINK : record.EMORO_REVIEW_LINK;
  const value = (raw ?? "").trim();
  if (!value || value.includes("PASTE")) return "";
  return value;
}

/** Make's stored Leave sentences. The voucher clause is not added. The review clause is added only when a real link is configured. */
export function leaveSms(input: { name: string; brand: string; address: string; outcome: "complete" | "return"; reviewLink?: string }): string {
  const first = leaveFirstName(input.name);
  const hello = first ? `Hi ${first}` : "Hi";
  if (input.outcome === "return") {
    return `${hello}, ${input.brand} here. Today's work at ${input.address} is done. We will be in touch soon to arrange the next visit. Thank you for your patience. - ${input.brand}`;
  }
  const link = (input.reviewLink ?? "").trim();
  const review = link && !link.includes("PASTE") ? ` If you were happy with our work, we'd really appreciate a Google review: ${link}` : "";
  return `${hello}, the works at ${leaveShortAddress(input.address)} are now complete. Thank you for your cooperation and understanding, and all the best!${review} - ${input.brand}`;
}

export function leaveSummary(input: { visit: number; outcome: "complete" | "return"; checklist: string; issues: string }): string {
  const head = input.outcome === "complete" ? "Job complete." : "Return visit needed.";
  const check = input.checklist ? ` Checklist: ${input.checklist}` : "";
  const issues = input.issues ? ` | ISSUES: ${input.issues}` : "";
  return `Visit ${input.visit} left. ${head}${check}${issues}`;
}

export function leaveIssueComment(visit: number, when: string, issues: string): string {
  return `Issues found on visit ${visit} (${when}): ${issues}`;
}

export function melbourneLeaveDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", day: "numeric", month: "long", year: "numeric" }).format(now);
}

export function melbourneLeaveStamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const offset = pick("timeZoneName").replace("GMT", "") || "+00:00";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}:${pick("second")}${offset}`;
}
