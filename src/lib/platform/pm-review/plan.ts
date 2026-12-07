import type { Business } from "@/lib/jobs-app/types";
import { siteUrl } from "@/lib/content";
import { introInWindow, introTestInbox } from "@/lib/platform/intro/plan";
import { completionBrand } from "@/lib/platform/completion/plan";
import { signFeedbackToken } from "@/lib/platform/feedback/token";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Real jobs are never emailed by this path. */
export function nativePmReviewEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_PM_REVIEW_EMAIL?: string }).PLATFORM_NATIVE_PM_REVIEW_EMAIL === "1";
}

export function nativePmReviewAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePmReviewEnabled(env) && phones.some((phone) => isTestJob(phone));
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

/** Short letter. No sales line. The comment is omitted when the tenant left none. */
export function pmReviewLetter(input: { address: string; score: number; comment: string; link: string; business: Business }): { text: string; html: string } {
  const brand = completionBrand(input.business).name;
  const place = input.address.trim() || "the job";
  const comment = input.comment.trim();
  const lines = [
    "Hi,",
    "",
    `The tenant at ${place} scored ${input.score}/10.`,
    "",
    ...(comment ? [comment, ""] : []),
    "You can read it here:",
    input.link,
    "",
    "Kind regards,",
    brand,
  ];
  const text = lines.join("\n");
  const html = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
  return { text, html };
}

