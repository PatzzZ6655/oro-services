import { introBodyToHtml, introEmailAddress, introStatusText } from "@/lib/jobs-app/intro-email";
import type { Business } from "@/lib/jobs-app/types";
import { emailSendWindow } from "@/lib/platform/email-window";
import { nativePathOpen, realMailTo, realSwitchOn } from "@/lib/platform/real-switch";
import { gmailApiId } from "@/lib/platform/gmail-ids";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Real jobs stay on Make even when this is on. */
export function nativeIntroEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_INTRO?: string }).PLATFORM_NATIVE_INTRO === "1";
}

/** The native intro runs only for a TEST job, and only when the flag is exactly on. */
export function nativeIntroAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeIntroEnabled(env), testJob: isTestJob(phones), real: realSwitchOn(env, "intro") });
}

/** Make sends a test intro here, and never to the address on the preview. */
export const introTestInbox = "zhuyubskl@gmail.com";

/** 07:30 through 17:29 Melbourne, including weekends. 17:30 waits until the next 07:30. */
export function introInWindow(now = new Date()): boolean {
  return emailSendWindow(now);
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

/** A test job, or a real switch that is off, stays on the test inbox. A real job goes to the tenants only. */
export function introMail(input: { testJob: boolean; real: boolean; emails: readonly string[] }): { toAddress: string; testMode: boolean } {
  if (input.testJob || !input.real) return { toAddress: introTestInbox, testMode: true };
  return { toAddress: realMailTo({ testJob: false, real: true, addresses: input.emails, testInbox: introTestInbox }), testMode: false };
}

/** Make's flush reads this payload. The PM is never copied. */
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
  toAddress?: string;
  testMode?: boolean;
}): string {
  const from = introFrom(input.business);
  const to = input.toAddress || introTestInbox;
  return JSON.stringify({
    v: 1,
    sender: "platform",
    testMode: input.testMode !== false,
    business: input.business,
    brand: from.brand,
    from: `${from.fromName} <${from.alias}>`,
    jobId: input.jobId,
    address: input.address,
    pmAgency: input.pmAgency,
    desc: input.desc,
    tenants: [{ name: input.name.trim() || "Tenant", email: to }],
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
  /** Gmail users.messages id. Make's schedule module reads this field. */
  gmailMessageId?: string;
  /** Gmail thread id. Make sends the schedule mail on this thread. */
  gmailThreadId?: string;
}): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    "Intro Email status": { select: { name: input.status } },
    "Intro Email at": { date: { start: input.stamp, time_zone: "Australia/Melbourne" } },
    "Intro Email payload": rich(input.payload),
  };
  if (input.clearFlag) properties["Email Flag"] = { rich_text: [] };
  else if (input.emailFlag) properties["Email Flag"] = rich(input.emailFlag);
  const messageId = gmailApiId(input.gmailMessageId ?? "");
  const threadId = gmailApiId(input.gmailThreadId ?? "");
  if (messageId) properties["Email Msg ID"] = rich(messageId);
  if (threadId) properties["Email Thread ID"] = rich(threadId);
  return properties;
}

/** Make's morning flush sends any queued intro whose payload still has a description. A platform queue keeps the letter in its own store and clears that description here. */
export function introHoldForMake(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as { desc?: unknown };
    parsed.desc = "";
    return JSON.stringify(parsed);
  } catch {
    return payload;
  }
}

export function introHtml(body: string, business: Business): string {
  return introBodyToHtml(body, introFrom(business).brand);
}

export function introOutcomeMessage(status: string): string {
  return introStatusText(status, "");
}

export const introNoEmailFlag = "No tenant email - SMS only";
