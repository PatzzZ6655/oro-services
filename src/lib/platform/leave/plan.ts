import type { Business } from "@/lib/jobs-app/types";
import { siteUrl } from "@/lib/content";
import { feedbackSecret, readFeedbackToken, signFeedbackToken } from "@/lib/platform/feedback/token";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** A real job shows the tap-to-send SMS link. A test phone keeps the test note. */
export function leaveIsTest(phones: readonly string[]): boolean {
  return phones.some((phone) => isTestJob(phone));
}

/** Make creates a voucher only on a finished job, with the box ticked, no voucher yet, and not a rework. */
export function shouldIssueLeaveVoucher(input: { outcome: "complete" | "return"; includeVoucher: boolean; rework: boolean; hasVoucher: boolean }): boolean {
  return input.outcome === "complete" && input.includeVoucher && !input.rework && !input.hasVoucher;
}

/** Off unless the env is exactly 1. Every other job still calls Make. */
export function nativeLeaveEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_LEAVE?: string }).PLATFORM_NATIVE_LEAVE === "1";
}

/** Native Leave only when the flag is on and a contact phone is 0430016655. */
export function nativeLeaveAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeLeaveEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "leave") });
}

export const jobCompleteOutcome = "Job complete";
export const returnVisitOutcome = "Return visit needed";
export const jobFinishStatus = "Mark as Job Finish";

/** Invoicing or later, and a return visit, stay as they are. Earlier work can still be marked finished. */
export function leaveKeepsJobStatus(status: string): boolean {
  const name = status.trim();
  if (!name) return false;
  if (name.startsWith("Invoicing") || name.startsWith("Aftercare")) return true;
  return name === "Complete" || name === "Overdued" || name === "Return Visit" || name === "Mark as Job Finish" || name === "Bad Debt" || name === "Cancelled" || name === "Refund" || name === "Combined";
}

/** The job status Leave should write. Blank means leave the current status alone. */
export function leaveJobStatus(current: string, outcome: "complete" | "return"): string {
  if (outcome !== "complete" || leaveKeepsJobStatus(current)) return "";
  return jobFinishStatus;
}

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

/** The existing per-job /rate/ page. Empty when that link cannot be signed. */
export function leaveReviewLink(input: { business: Business; jobId: string; address: string }, env: object = process.env): string {
  const secret = feedbackSecret(env as NodeJS.ProcessEnv);
  const token = signFeedbackToken({ jobId: input.jobId, business: input.business, address: input.address }, secret);
  if (!token || !readFeedbackToken(token, secret)) return "";
  return `${siteUrl}/rate/${token}`;
}

/** Same six characters Make uses: the job id without dashes, positions 26–31. */
export function leaveVoucherCode(business: Business, jobId: string): string {
  const tail = jobId.replace(/-/g, "").toUpperCase().slice(26, 32);
  if (tail.length < 6) return "";
  return `${business === "emporo" ? "EMP" : "EMB"}-${tail}`;
}

/** Three months after the Melbourne date, as Make prints it: 7 Mar 2027. */
export function leaveVoucherExpiryText(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const shifted = new Date(Date.UTC(pick("year"), pick("month") - 1 + 3, pick("day")));
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][shifted.getUTCMonth()] ?? "";
  return `${shifted.getUTCDate()} ${month} ${shifted.getUTCFullYear()}`;
}

/**
 * Complete sentence. Review and voucher are added only when those strings are passed.
 * Order is thank-you, review clause, voucher sentence, sign-off.
 */
export function leaveSms(input: { name: string; brand: string; address: string; outcome: "complete" | "return"; reviewLink?: string; voucher?: string }): string {
  const first = leaveFirstName(input.name);
  const hello = first ? `Hi ${first}` : "Hi";
  if (input.outcome === "return") {
    return `${hello}, ${input.brand} here. Today's work at ${input.address} is done. We will be in touch soon to arrange the next visit. Thank you for your patience. - ${input.brand}`;
  }
  const link = (input.reviewLink ?? "").trim();
  const review = link ? ` If you were happy with our work, we'd really appreciate a review: ${link}` : "";
  const voucher = (input.voucher ?? "").trim();
  const thanks = voucher ? ` ${voucher}` : "";
  return `${hello}, the works at ${leaveShortAddress(input.address)} are now complete. Thank you for your cooperation and understanding, and all the best!${review}${thanks} - ${input.brand}`;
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
