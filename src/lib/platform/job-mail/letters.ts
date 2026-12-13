import { isTestJob } from "@/lib/platform/test-job";

export const keyMailTestInbox = "zhuyubskl@gmail.com";

/** The address Confirm should show. A test job is rewritten to the test inbox before send. */
export function keyMailShownTo(input: { title?: string; address?: string; phones?: readonly string[]; pmEmail?: string }): string {
  if (jobIsTest(input)) return keyMailTestInbox;
  return (input.pmEmail ?? "").trim();
}

export function nativeKeyEmailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_KEY_EMAIL === "1";
}

export function nativeNeighbourEmailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_NEIGHBOUR_EMAIL === "1";
}

export function jobMailFrom(business: "emoro" | "emporo"): { brand: string; fromName: string; alias: string } {
  if (business === "emporo") return { brand: "Emporo Plumbing", fromName: "Emporo Plumbing", alias: "info.emporo@orosvc.com" };
  return { brand: "Emoro Building", fromName: "Emoro Building", alias: "info.emoro@orosvc.com" };
}

export function jobIsTest(input: { phones?: readonly string[]; title?: string; address?: string }): boolean {
  if (isTestJob(input.phones ?? [])) return true;
  return /^\s*TEST\b/i.test(input.title ?? "") || /^\s*TEST\b/i.test(input.address ?? "");
}

/** Make's dddd D MMMM in Melbourne, for a YYYY-MM-DD date. Other text is kept. */
export function melbourneLongDay(value: string): string {
  const head = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(head)) return value.trim();
  const date = new Date(`${head}T12:00:00+11:00`);
  if (Number.isNaN(date.getTime())) return value.trim();
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", weekday: "long", day: "numeric", month: "long" }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")}`;
}

export function firstWord(value: string): string {
  const word = value.trim().split(/\s+/)[0] ?? "";
  return word || "there";
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function usableEmail(value: string): string {
  const email = value.trim().toLowerCase();
  return email.includes("@") ? email : "";
}

export type KeyLetter = {
  send: boolean;
  reason: "" | "already" | "no-email";
  to: string;
  bcc: string;
  subject: string;
  html: string;
  fromName: string;
  alias: string;
};

/** The key-pickup letter Make sends. A test job goes only to the test inbox, with no copy. */
export function planKeyPickupLetter(input: {
  business: "emoro" | "emporo";
  address: string;
  pmFirst: string;
  pmEmail: string;
  pickupDate: string;
  alreadySent: boolean;
  force: boolean;
  testJob: boolean;
}): KeyLetter {
  const from = jobMailFrom(input.business);
  const quiet = (reason: KeyLetter["reason"]): KeyLetter => ({ send: false, reason, to: "", bcc: "", subject: "", html: "", fromName: from.fromName, alias: from.alias });
  if (input.alreadySent && !input.force) return quiet("already");
  const pmEmail = usableEmail(input.pmEmail);
  if (!pmEmail) return quiet("no-email");
  const address = input.address.trim();
  const pickup = melbourneLongDay(input.pickupDate);
  const greeting = firstWord(input.pmFirst);
  const html = `Hi ${escapeHtml(greeting)},<br><br>We've been asked to attend <b>${escapeHtml(address)}</b>, which we understand is vacant, so we'll need to collect the keys from your office.<br><br>We're planning to pick them up on <b>${escapeHtml(pickup)}</b>. Would you mind having the keys ready for us? Much appreciated.<br><br>We'll return the keys to your office as soon as the works are finished.<br><br>Kind regards,<br>${from.brand}`;
  const subject = `${input.testJob ? "[TEST] " : ""}Key pickup – ${address} – ${from.brand}`;
  return {
    send: true,
    reason: "",
    to: input.testJob ? keyMailTestInbox : pmEmail,
    bcc: input.testJob ? "" : from.alias,
    subject,
    html,
    fromName: from.fromName,
    alias: from.alias,
  };
}

export type NeighbourLetter = {
  send: boolean;
  reason: "" | "no-email";
  to: string;
  bcc: string;
  subject: string;
  html: string;
  fromName: string;
  alias: string;
  contacted: string;
};

/** The neighbour letter Make sends. Followed up and Booked are left as they are. */
export function planNeighbourLetter(input: {
  business: "emoro" | "emporo";
  address: string;
  summary: string;
  date: string;
  impactLine: string;
  toName: string;
  toEmail: string;
  contacted: string;
  testJob: boolean;
}): NeighbourLetter {
  const from = jobMailFrom(input.business);
  const quiet = (): NeighbourLetter => ({ send: false, reason: "no-email", to: "", bcc: "", subject: "", html: "", fromName: from.fromName, alias: from.alias, contacted: input.contacted });
  const toEmail = usableEmail(input.toEmail);
  if (!toEmail) return quiet();
  const address = input.address.trim();
  const summary = input.summary.trim();
  const when = melbourneLongDay(input.date);
  const planned = when ? `, planned for <b>${escapeHtml(when)}</b>` : "";
  const impact = input.impactLine.trim() ? `${input.impactLine.trim()} ` : "";
  const greeting = firstWord(input.toName);
  const html = `Hi ${escapeHtml(greeting)},<br><br>I&#39;m Pat from ${from.brand}. We&#39;re doing some ${escapeHtml(summary)} at <b>${escapeHtml(address)}</b>${planned}. ${escapeHtml(impact)}Is there a time that suits, or anything we should know?<br><br>Reply here or call or text me on 0430 016 655.<br><br>Kind regards,<br>${from.brand}`;
  const subject = `${input.testJob ? "[TEST] " : ""}Upcoming works near your property – ${address} – ${from.brand}`;
  const current = input.contacted.trim();
  const contacted = current === "Followed up" || current === "Booked" ? current : "N1 sent";
  return {
    send: true,
    reason: "",
    to: input.testJob ? keyMailTestInbox : toEmail,
    bcc: input.testJob ? "" : from.alias,
    subject,
    html,
    fromName: from.fromName,
    alias: from.alias,
    contacted,
  };
}

export function keptThreadId(existing: string, created: string): string {
  const current = existing.trim();
  return current || created.trim();
}
