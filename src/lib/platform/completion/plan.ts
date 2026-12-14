import type { Business } from "@/lib/jobs-app/types";
import { emailBodyHtml } from "@/lib/email-signature";
import { introInWindow, introTestInbox } from "@/lib/platform/intro/plan";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Real jobs are never emailed by this path. */
export function nativeCompletionEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_COMPLETION_EMAIL?: string }).PLATFORM_NATIVE_COMPLETION_EMAIL === "1";
}

export function nativeCompletionAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeCompletionEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "completion") });
}

export { introInWindow as completionInWindow, introTestInbox as completionTestInbox };

/** The line Leave shows after a complete visit. Empty when nothing was queued. */
export function completionStatusLine(status: string, to: string): string {
  const address = to.trim();
  if (!address) return "";
  if (status === "sent") return `Completion email sent to ${address}`;
  if (status === "queued") return `Completion email queued for 07:30 to ${address}`;
  return "";
}

export function completionBrand(business: Business): { name: string; alias: string } {
  if (business === "emporo") return { name: "Emporo Plumbing", alias: "info.emporo@orosvc.com" };
  return { name: "Emoro Building", alias: "info.emoro@orosvc.com" };
}

/** Make escapes only & and < in the address. */
export function completionAddress(address: string): string {
  return address.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/** Make's greeting. More than three named people becomes "all". */
export function completionGreeting(names: readonly string[]): string {
  const firsts = names.map((name) => name.trim().split(/\s+/)[0] ?? "").filter(Boolean).slice(0, 5);
  const count = firsts.length;
  if (count > 3) return "all";
  if (count === 3) return `${firsts[0]}, ${firsts[1]} and ${firsts[2]}`;
  if (count === 2) return `${firsts[0]} and ${firsts[1]}`;
  if (count === 1) return firsts[0] ?? "there";
  return "there";
}

/** Make's completion HTML, verbatim. No review link and no voucher. */
export function completionHtml(input: { business: Business; address: string; names: readonly string[]; vacant?: boolean }): string {
  const brand = completionBrand(input.business).name;
  const place = `<b>${completionAddress(input.address)}</b>`;
  if (input.vacant) {
    return `Hi there,<br><br>The works at ${place} are now complete. We will return the keys to your office as soon as possible. Thanks for your help.<br><br>Kind regards,<br>${brand}`;
  }
  return `Hi ${completionGreeting(input.names)},<br><br>The works at ${place} are now complete. Thank you very much for your patience and cooperation. If you notice anything or have any questions, just reply to this email.<br><br>Kind regards,<br>${brand}`;
}

/** The letter as plain text. Make's HTML entities are turned back into characters. */
export function completionPlain(html: string): string {
  return completionText(html).replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

/** The letter plus the company logo signature. The words of the letter stay as they are. */
export function signedCompletionHtml(text: string, business: Business): string {
  return emailBodyHtml(text, business);
}

export function completionText(html: string): string {
  return html
    .replace(/<br><br>/g, "\n\n")
    .replace(/<br>/g, "\n")
    .replace(/<\/?b>/g, "");
}

/** Re: plus the intro subject. An existing Re: is not doubled. */
/** Jobs finished in the last 3 days that Make would still email. This does not send anything. */
export function completionCatchUpNote(jobs: readonly { jobId: string; completedAt: string; emailed: boolean; threadId: string }[], now = new Date()): string {
  const cutoff = now.getTime() - 3 * 24 * 60 * 60 * 1000;
  const waiting = jobs.filter((job) => {
    const completed = Date.parse(job.completedAt);
    return !job.emailed && job.threadId.trim().length > 0 && Number.isFinite(completed) && completed >= cutoff && completed <= now.getTime();
  });
  if (waiting.length === 0) return "No completion emails are waiting from the last 3 days. Nothing was sent.";
  return `Not emailed yet (last 3 days): ${waiting.map((job) => job.jobId).join(", ")}. Nothing was sent.`;
}

export function completionSubject(address: string, business: Business, options?: { replyTo?: string; vacant?: boolean }): string {
  const brand = completionBrand(business).name;
  const subject = `Repair Request At ${address} – ${brand}`;
  const reply = options?.vacant !== true && (options?.replyTo ?? "keep").trim().length > 0;
  return reply ? `Re: ${subject}` : subject;
}
