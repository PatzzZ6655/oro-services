import { createHmac, timingSafeEqual } from "node:crypto";

import { siteUrl } from "@/lib/content";

export const muteButtonLabel = "不再提醒";

export const muteKindTitle: Record<MuteKind, string> = {
  booking: "No booking",
  leave: "No leave",
  invoice: "No tax invoice",
  unpaid: "Invoice unpaid",
};
export const muteTtlMs = 30 * 24 * 60 * 60 * 1000;

export type MuteKind = "booking" | "leave" | "invoice" | "unpaid";

export type MuteClaim = { jobId: string; kind: MuteKind; occurrence: string };

const kinds: readonly MuteKind[] = ["booking", "leave", "invoice", "unpaid"];

export function missedOccurrence(job: { visitId?: string; latestVisitDate?: string; scheduledDate: string; invoiceId?: string; invoiceIssueDate: string; completedDate: string; since: string }, kind: MuteKind): string {
  if (kind === "leave") return (job.visitId ?? "").trim() || `sched:${(job.latestVisitDate || job.scheduledDate).trim()}`;
  if (kind === "unpaid") return (job.invoiceId ?? "").trim() || `issue:${job.invoiceIssueDate.trim()}`;
  if (kind === "invoice") return `finish:${job.completedDate.trim()}`;
  return `since:${job.since.trim()}`;
}

export function dismissalKey(jobId: string, kind: string, occurrence: string): string {
  return `${jobId.replace(/-/g, "").toLowerCase()}:${kind}:${occurrence}`;
}

export function withoutDismissed<T extends { jobId: string; kind: string; occurrence: string }>(alerts: readonly T[], dismissed: ReadonlySet<string>): T[] {
  return alerts.filter((alert) => !dismissed.has(dismissalKey(alert.jobId, alert.kind, alert.occurrence)));
}

function secretOf(secret: string): string {
  return secret.trim();
}

export function muteToken(claim: MuteClaim, secret: string, expiresAt: number): string {
  const body = Buffer.from(JSON.stringify({ j: claim.jobId, k: claim.kind, o: claim.occurrence, e: expiresAt }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secretOf(secret)).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readMuteToken(token: string, secret: string, now = Date.now()): MuteClaim | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || secretOf(secret).length < 16) return null;
  const expected = createHmac("sha256", secretOf(secret)).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { j?: unknown; k?: unknown; o?: unknown; e?: unknown };
    const kind = kinds.find((item) => item === parsed.k) ?? "";
    if (typeof parsed.j !== "string" || !parsed.j.trim() || !kind || typeof parsed.o !== "string" || typeof parsed.e !== "number" || parsed.e < now) return null;
    return { jobId: parsed.j.trim(), kind, occurrence: parsed.o };
  } catch {
    return null;
  }
}

export function mutePageUrl(claim: MuteClaim, secret: string, now = Date.now()): string {
  const token = muteToken(claim, secret, now + muteTtlMs);
  return `${siteUrl.replace(/\/$/, "")}/remind/mute?t=${encodeURIComponent(token)}`;
}

export function muteButton(alert: MuteClaim, secret: string, now = Date.now()): { text: string; url: string } | null {
  if (secretOf(secret).length < 16 || !alert.occurrence) return null;
  return { text: muteButtonLabel, url: mutePageUrl({ jobId: alert.jobId, kind: alert.kind, occurrence: alert.occurrence }, secret, now) };
}

export type MissedReplyMarkup = { inline_keyboard: { text: string; url: string }[][] };

/** The keyboard a real send posts. A short or missing TELEGRAM_WEBHOOK_SECRET leaves only Open job. */
export function missedStepReplyMarkup(alert: MuteClaim & { button: { text: string; url: string } }, secret: string, now = Date.now()): MissedReplyMarkup {
  const mute = muteButton(alert, secret, now);
  return { inline_keyboard: [[{ text: alert.button.text, url: alert.button.url }, ...(mute ? [mute] : [])]] };
}
