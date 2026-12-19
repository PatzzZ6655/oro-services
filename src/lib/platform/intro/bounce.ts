import { siteUrl } from "@/lib/content";
import { muteEmailKey, muteJobKey, pmWrongEmailDraft } from "@/lib/platform/contacts/mute";

export type ParsedBounce = {
  recipient: string;
  statusCode: string;
  detail: string;
  messageId: string;
  permanent: boolean;
};

const emailInText = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function headerValue(raw: string, name: string): string {
  const match = raw.match(new RegExp(`^${name}:\\s*(.+)$`, "im"));
  return match?.[1]?.trim() ?? "";
}

function firstEmail(value: string): string {
  const found = value.match(emailInText);
  return found?.[0] ? muteEmailKey(found[0]) : "";
}

/** Permanent 5xx / 5.x.x only. Temporary 4xx stays unmarked. */
export function bounceIsPermanent(statusCode: string, detail: string): boolean {
  const status = statusCode.trim();
  if (/^5\.\d+\.\d+/.test(status) || /^5\d\d\b/.test(status)) return true;
  if (/^4\.\d+\.\d+/.test(status) || /^4\d\d\b/.test(status)) return false;
  return /\b5\d\d\b/.test(detail) || /\b5\.\d+\.\d+\b/.test(detail);
}

/** Read a mailer-daemon / DSN bounce. Temporary failures return null. */
export function parsePermanentBounce(raw: string): ParsedBounce | null {
  const text = raw.replace(/\r\n/g, "\n");
  if (!text.trim()) return null;
  const from = headerValue(text, "From").toLowerCase();
  const subject = headerValue(text, "Subject").toLowerCase();
  const looksLikeBounce = /mailer-daemon|mail delivery|postmaster|delivery status notification|undeliver/i.test(`${from} ${subject} ${text.slice(0, 400)}`);
  if (!looksLikeBounce && !/Final-Recipient:/i.test(text) && !/Diagnostic-Code:/i.test(text)) return null;

  const statusCode = (text.match(/^Status:\s*([245]\.\d+\.\d+|[245]\d\d)/im)?.[1]
    ?? text.match(/\b(5\.\d+\.\d+|4\.\d+\.\d+)\b/)?.[1]
    ?? text.match(/\b(550|551|552|553|554|450|451|452)\b/)?.[1]
    ?? "").trim();
  const diagnostic = headerValue(text, "Diagnostic-Code") || (text.match(/\b55\d[^\n]{0,160}/)?.[0] ?? "");
  const recipient = firstEmail(headerValue(text, "Final-Recipient") || headerValue(text, "Original-Recipient"))
    || firstEmail(text.match(/The following address(?:es)? failed:[\s\S]{0,200}/i)?.[0] ?? "")
    || firstEmail(text);
  const messageId = (headerValue(text, "Original-Message-ID") || headerValue(text, "In-Reply-To") || "").replace(/[<>]/g, "").trim();
  if (!recipient) return null;
  if (!bounceIsPermanent(statusCode, `${diagnostic} ${text}`)) return null;
  return {
    recipient,
    statusCode: statusCode || "5xx",
    detail: diagnostic.slice(0, 240),
    messageId,
    permanent: true,
  };
}

export function introIsBounced(status: string | undefined, bouncedAt?: string): boolean {
  if ((bouncedAt ?? "").trim()) return true;
  return (status ?? "").trim().toLowerCase().replace(/\s+/g, "") === "bounced";
}

export function bounceAlertText(input: { address: string; recipient: string; statusCode: string }): string {
  const address = input.address.trim() || "Job";
  const recipient = input.recipient.trim() || "tenant email";
  const code = input.statusCode.trim() || "5xx";
  return [`📬 <b>Intro bounced</b>`, address, `${recipient} · ${code}`].join("\n");
}

export function bounceSmsUrl(input: { jobId: string; business: string; origin?: string }): string {
  const origin = (input.origin ?? siteUrl).replace(/\/$/, "");
  const params = new URLSearchParams({ job: input.jobId });
  if (input.business === "emoro" || input.business === "emporo") params.set("business", input.business);
  return `${origin}/internal/sms-reply?${params.toString()}`;
}

export function bounceSmsKeyboard(input: { jobId: string; business: string; origin?: string }): { inline_keyboard: { text: string; url: string }[][] } {
  return { inline_keyboard: [[{ text: "💬短信", url: bounceSmsUrl(input) }]] };
}

export function bouncePmDraft(input: { address: string; tenantName: string; recipient: string }) {
  return pmWrongEmailDraft({
    address: input.address,
    tenantName: input.tenantName,
    wrongEmail: input.recipient,
    bounced: true,
  });
}

export function bounceJobKey(jobId: string): string {
  return muteJobKey(jobId);
}
