import type { Business } from "@/lib/jobs-app/types";
import { siteUrl } from "@/lib/content";
import { mapsHref } from "@/lib/jobs-app/address";
import { australianSmsNumber } from "@/lib/sms-link";
import { melbourneEmailOpen } from "@/lib/platform/email-window";
import { introInWindow, introTestInbox } from "@/lib/platform/intro/plan";
import { completionBrand } from "@/lib/platform/completion/plan";
import { signFeedbackToken } from "@/lib/platform/feedback/token";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Real jobs are never emailed by this path. */
export function nativePmReviewEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_PM_REVIEW_EMAIL?: string }).PLATFORM_NATIVE_PM_REVIEW_EMAIL === "1";
}

export function nativePmReviewAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativePmReviewEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "pmReview") });
}

export { introInWindow as pmReviewInWindow, introTestInbox as pmReviewTestInbox };

/** 0–5 stays with Pat. 6–7 thanks the tenant. 8–10 can go to the property manager. */
export function pmReviewBand(score: number): "none" | "tenant" | "pm" {
  if (score >= 8) return "pm";
  if (score >= 6) return "tenant";
  return "none";
}

/** A Message-ID can be used for In-Reply-To. A bare Gmail thread id cannot. */
export function scheduleMessageId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || !trimmed.includes("@") || /\s/.test(trimmed)) return "";
  return trimmed.startsWith("<") ? trimmed : `<${trimmed}>`;
}

/** The first Schedule Created email uses this subject. Re: is added only when that message id is known. */
export function pmReviewSubject(address: string, replyTo: string): string {
  const base = `${address.trim() || "the job"}_Schedule Created`;
  return replyTo.trim() ? `Re: ${base}` : base;
}

/** The tenant intro subject. Re: is added only when that message id is known. */
export function tenantThanksSubject(address: string, business: Business, replyTo: string): string {
  const brand = completionBrand(business).name;
  const base = `Repair Request At ${address.trim() || "the job"} – ${brand}`;
  return replyTo.trim() ? `Re: ${base}` : base;
}

export function tenantFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "there";
}

/** Thank-you to the tenant. A comment adds one sentence. Emporo signs Emporo Plumbing. */
export function tenantThanksLetter(input: { name: string; address: string; comment: string; business: Business }): { text: string; html: string } {
  const brand = completionBrand(input.business).name;
  const noted = input.comment.trim() ? " We've noted your comments." : "";
  const text = [
    `Hi ${tenantFirstName(input.name)},`,
    "",
    `Thank you for taking the time to rate our recent work at ${input.address.trim() || "the job"}. We appreciate your feedback and will keep working to do even better next time.${noted}`,
    "",
    "Kind regards,",
    brand,
  ].join("\n");
  const html = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
  return { text, html };
}

export function pmReviewLink(input: { jobId: string; business: Business; address: string }, env: object = process.env): string {
  const secret = ((env as { INTERNAL_SESSION_SECRET?: string; FEEDBACK_LINK_SECRET?: string }).INTERNAL_SESSION_SECRET
    ?? (env as { FEEDBACK_LINK_SECRET?: string }).FEEDBACK_LINK_SECRET
    ?? "").trim();
  const token = signFeedbackToken(input, secret);
  if (!token) return "";
  return `${siteUrl}/review/${token}`;
}

/** Warm letter to the property manager. The comment line is left out when the tenant wrote nothing. */
export function pmReviewLetter(input: { address: string; score: number; comment: string; link: string; business: Business; work?: string }): { text: string; html: string } {
  const brand = completionBrand(input.business).name;
  const place = input.address.trim() || "the job";
  const comment = input.comment.trim();
  const work = (input.work ?? "").trim();
  const workLine = work ? `\n\nWork: ${work}` : "";
  const commentLine = comment ? `\n\nTenant's comment: "${comment}"` : "";
  const lines = [
    "Hi,",
    "",
    `Just a quick note to share some great feedback. The tenant at ${place} rated our recent work ${input.score}/10, and we're really pleased the job went well for them.${workLine}${commentLine}`,
    "",
    "You can view the feedback here, and you're welcome to pass it on to the owner:",
    input.link,
    "",
    "Thanks again for trusting us with this job. We look forward to helping with the next one.",
    "",
    "Kind regards,",
    brand,
  ];
  const text = lines.join("\n");
  const html = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
  return { text, html };
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Title plus two lines. The address and the SMS action are links, not raw URLs. */
export function lowScoreAlert(input: { address: string; score: number; comment: string; phone: string; reminder?: boolean }): string {
  const place = input.address.trim() || "No address";
  const address = `<a href="${esc(mapsHref(place))}">${esc(place)}</a>`;
  const number = australianSmsNumber(input.phone);
  const sms = number ? `<a href="sms:${number}">💬短信</a>` : "";
  const comment = esc(input.comment.trim() || "No comment");
  const title = input.reminder ? "🔔 <b>Low score still open</b>" : "😟 <b>Low score</b>";
  return [title, `${address} · ${input.score}/10`, [comment, sms].filter(Boolean).join(" · ")].join("\n");
}

export function lowScoreButton(jobId: string): string {
  return `hd.low.${jobId.replace(/-/g, "").toLowerCase().slice(0, 32)}`;
}

/** Silent FYI for an 8–10 score. Title plus at most two detail lines. */
export function goodScoreAlert(input: { address: string; score: number; comment: string; work?: string }): string {
  const place = input.address.trim() || "No address";
  const address = `<a href="${esc(mapsHref(place))}">${esc(place)}</a>`;
  const comment = esc(input.comment.trim());
  const work = esc((input.work ?? "").trim());
  const detail = comment || work || "No comment";
  return [`⭐ <b>Good review</b>`, `${address} · ${input.score}/10`, detail].join("\n");
}

/** True when the alert was created before 07:30 Melbourne on the morning of `now`. */
export function lowScoreReminderDue(queuedAt: Date, now: Date): boolean {
  return queuedAt.getTime() < melbourneEmailOpen(now).getTime();
}

