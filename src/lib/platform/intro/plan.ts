import { introBodyToHtml, introEmailAddress, introStatusText } from "@/lib/jobs-app/intro-email";
import type { Business } from "@/lib/jobs-app/types";
import { melbourneHour } from "@/lib/job-status/chase";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Real jobs stay on Make even when this is on. */
export function nativeIntroEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_INTRO?: string }).PLATFORM_NATIVE_INTRO === "1";
}

/** The native intro runs only for a TEST job, and only when the flag is exactly on. */
export function nativeIntroAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativeIntroEnabled(env) && isTestJob(phones);
}

/** Make sends a test intro here, and never to the address on the preview. */
export const introTestInbox = "zhuyubskl@gmail.com";

/** 08:00 through 16:59 Melbourne, including weekends. 17:00 waits until the next morning. */
export function introInWindow(now = new Date()): boolean {
  const hour = melbourneHour(now);
  return hour >= 8 && hour < 17;
}

export function melbourneIntroStamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

export function introFrom(business: Business): { fromName: string; alias: string; brand: string } {
  if (business === "emporo") return { fromName: "Emporo Plumbing", alias: "info.emporo@orosvc.com", brand: "Emporo Plumbing" };
  return { fromName: "Emoro Building", alias: "info.emoro@orosvc.com", brand: "Emoro Building" };
}

export function chosenIntroEmails(tenants: readonly { email: string }[]): string[] {
  const found = new Set<string>();
  for (const tenant of tenants) {
    const email = introEmailAddress(tenant.email);
    if (email) found.add(email.toLowerCase());
  }
  return [...found];
}

/** Make's flush reads this payload. The only address in it is the test inbox. */
export function introNotionPayload(input: {
  business: Business;
  jobId: string;
  address: string;
  pmAgency: string;
  desc: string;
  subject: string;
  body: string;
  name: string;
  stamp: string;
}): string {
  const from = introFrom(input.business);
  return JSON.stringify({
    v: 1,
    sender: "platform",
    testMode: true,
    business: input.business,
    brand: from.brand,
    from: `${from.fromName} <${from.alias}>`,
    jobId: input.jobId,
    address: input.address,
    pmAgency: input.pmAgency,
    desc: input.desc,
    tenants: [{ name: input.name.trim() || "Tenant", email: introTestInbox }],
    confirmedAt: input.stamp,
    ccPm: "0",
    pmEmail: "",
    subject: input.subject,
    body: input.body,
  });
}

export function payloadSender(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as { sender?: unknown };
    return typeof parsed.sender === "string" ? parsed.sender : "";
  } catch {
    return "";
  }
}

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const chunks: { type: "text"; text: { content: string } }[] = [];
  for (let index = 0; index < content.length && chunks.length < 8; index += 1900) {
    chunks.push({ type: "text", text: { content: content.slice(index, index + 1900) } });
  }
  return { rich_text: chunks };
}

/** The Notion fields Make writes for an intro. Job Status is not one of them. */
export function introNotionProperties(input: {
  status: "queued" | "sent" | "skipped" | "failed";
  payload: string;
  stamp: string;
  emailFlag?: string;
  clearFlag?: boolean;
  messageId?: string;
}): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    "Intro Email status": { select: { name: input.status } },
    "Intro Email at": { date: { start: input.stamp, time_zone: "Australia/Melbourne" } },
    "Intro Email payload": rich(input.payload),
  };
  if (input.clearFlag) properties["Email Flag"] = { rich_text: [] };
  else if (input.emailFlag) properties["Email Flag"] = rich(input.emailFlag);
  if (input.messageId) properties["Email Msg ID"] = rich(input.messageId);
  return properties;
}

export function introHtml(body: string, business: Business): string {
  return introBodyToHtml(body, introFrom(business).brand);
}

export function introOutcomeMessage(status: string): string {
  return introStatusText(status, "");
}

export const introNoEmailFlag = "No tenant email - SMS only";
