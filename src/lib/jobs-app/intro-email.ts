import { emailSignatureHtml, mailCompany, stripTextSignature } from "@/lib/email-signature";
import { firstName } from "@/lib/jobs-app/contact-groups";
import { jobDetailsBlock, type JobDetails } from "@/lib/jobs-app/job-details";
import { formatWorkList } from "@/lib/jobs-app/tenant-text";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { bookingChangeLine, bookingDayNotice, type NoticeVisit } from "@/lib/platform/schedule/notice";

export type IntroTenant = { name: string; email: string };

export type IntroPreview = {
  business: Business;
  brand: string;
  address: string;
  pmAgency: string;
  desc: string;
  tenants: IntroTenant[];
};

export function introSubject(address: string, brand: string): string {
  return `Repair Request At ${address} – ${brand}`;
}

export function introAgencyBit(pmAgency: string): string {
  const agency = pmAgency.trim();
  return agency ? ` at ${agency}` : "";
}

export function introFirstName(name: string): string {
  return firstName(name);
}

/** One tenant: Hi First,. Two: Hi First and First,. Three or more: Dear Tenants,. */
export function introGreeting(tenants: Array<{ name: string }>): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const tenant of tenants) {
    const first = introFirstName(tenant.name);
    if (!first) continue;
    const key = first.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(first);
  }
  if (names.length === 1) return `Hi ${names[0]},`;
  if (names.length === 2) return `Hi ${names[0]} and ${names[1]},`;
  if (names.length >= 3) return "Dear Tenants,";
  return "Hi there,";
}

export function introTenantLine(tenant: IntroTenant): string {
  const name = tenant.name.trim() || "Tenant";
  const email = tenant.email.trim();
  return email ? `${name} — ${email}` : `${name} — no email - not sent`;
}

/** Optional CC. An unticked box or a missing address sends an empty address, so Make can ignore it. */
export function introCcPayload(checked: boolean, pmEmail: string): { ccPm: "0" | "1"; pmEmail: string } {
  const email = pmEmail.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, 120);
  const cc = checked && email.includes("@") && !/\s/.test(email);
  return { ccPm: cc ? "1" : "0", pmEmail: cc ? email : "" };
}

export type IntroTemplate = "default" | "booked";

export function introBookedSubject(address: string, brand: string): string {
  return `Repair booked at ${address} – ${brand}`;
}

/** A Melbourne calendar day, plus the clock when the job has one. Otherwise a placeholder Pat can edit. */
export function introBookedWhen(scheduled: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(scheduled.trim());
  if (!match) return "[date] [time]";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day, 12));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return "[date] [time]";
  const date = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    weekday: "long",
    day: "numeric",
    month: "long",
  })
    .format(utc)
    .replace(",", "");
  if (!match[4] || !match[5]) return `${date}, [time]`;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour > 23 || minute > 59) return `${date}, [time]`;
  const suffix = hour >= 12 ? "pm" : "am";
  const hour12 = hour % 12 || 12;
  const clock = minute === 0 ? `${hour12}${suffix}` : `${hour12}:${String(minute).padStart(2, "0")}${suffix}`;
  return `${date}, around ${clock}`;
}

/** The visit notes. Both intro templates use this list so the wording cannot drift. */
const introHelpNotes = [
  "Timing: We always do our best to arrive on time. Occasionally, Melbourne traffic, an earlier job running over, or an urgent safety call such as a gas leak may mean we need to adjust the time. If so, we'll let you know as early as we can and rearrange at no extra cost. We really appreciate your flexibility.",
  "Access: Where possible, please make sure our tradie can reach the work area. It helps a lot if furniture or stored items are moved out of the way, and if you can let us know about any access codes, parking or building rules.",
  "Pets and children: For everyone's safety, we'd appreciate it if pets could be secured and children kept clear of the work area while we're working.",
  "Missed appointments: If we're unable to get access at the agreed time, we may need to rebook, and your property manager may be advised.",
  "Safety first: If our technician finds anything unsafe, we may need to isolate the gas, water or power, or postpone and reschedule the visit until it's made safe. Urgent safety repairs may extend the attendance time. Your safety and the property's safety come first, so we may use fixtures and fittings on site (such as taps and appliances) for safety checks and testing without prior notice.",
  "Cleaning and dust: We always tidy up and clean the work area before we leave. Some repairs use materials such as plaster, sealant, paint or grout that need time to cure and dry, and tasks like cutting or sanding can leave fine dust in the air that takes a little while to settle, so the area may not be completely spotless straight away. Opening a window or two for a few hours helps. We appreciate your understanding. If anything has clearly been left untidy, please take a photo and reply to this email, and we'll sort it out promptly.",
  "Photos: We may take before and after photos of the work area for your property manager's records.",
];

function introSignOff(business: Business, brand: string): string[] {
  const company = business === "emporo" ? "Emporo Plumbing Pty Ltd" : "Emoro Building Pty Ltd";
  const email = business === "emporo" ? "info.emporo@orosvc.com" : "info.emoro@orosvc.com";
  const abn = business === "emporo" ? "ABN 63 695 532 944" : "ABN 36 695 596 019";
  return ["Kind regards,", brand, "", company, "P  0430 016 655", `E  ${email}`, "W  www.orosvc.com", abn];
}

export function introBookedBody(preview: IntroPreview, name: string, when: string, bookedParagraph = "", details?: Partial<JobDetails> | null, notice?: { visits: readonly NoticeVisit[]; now?: Date }): string {
  const greeting = introGreeting(preview.tenants.length > 0 ? preview.tenants : [{ name, email: "" }]);
  const brand = preview.brand || businessLabel(preview.business);
  const agency = introAgencyBit(preview.pmAgency);
  const slot = when.trim() || "[date] [time]";
  return [
    greeting,
    "",
    `We hope you're having a great week. We're ${brand}, and your property manager${agency} has kindly asked us to look after a repair at ${preview.address}:`,
    "",
    formatWorkList(preview.desc),
    ...introDetailLines(details),
    "",
    bookedParagraph.trim() || `As discussed, we've booked the repair in for ${slot}.`,
    "",
    "To help everything go smoothly, we'd be grateful for your help with a few things:",
    "",
    ...introHelpNotes,
    "",
    "Our full terms are available at https://orosvc.com/terms.",
    "",
    notice ? bookingChangeLine(notice.visits, notice.now) : bookingDayNotice,
    "",
    "If you have any other questions, just reply to this email.",
    "",
    ...introSignOff(preview.business, brand),
  ].join("\n");
}

export function introTemplateText(template: IntroTemplate, preview: IntroPreview, name: string, scheduled = "", details?: Partial<JobDetails> | null): { subject: string; body: string } {
  if (template === "booked") {
    return {
      subject: introBookedSubject(preview.address, preview.brand || businessLabel(preview.business)),
      body: introBookedBody(preview, name, introBookedWhen(scheduled), "", details),
    };
  }
  return { subject: introSubject(preview.address, preview.brand || businessLabel(preview.business)), body: introBody(preview, name, details) };
}

function introDetailLines(details?: Partial<JobDetails> | null): string[] {
  const block = jobDetailsBlock(details);
  return block ? ["", block] : [];
}

const introNoteLabel = /^(Timing|Access|Pets and children|Missed appointments|Safety first|Cleaning and dust|Photos):\s*([\s\S]*)$/;

function introEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function introLinkTerms(escaped: string): string {
  return escaped.replace(/https:\/\/orosvc\.com\/terms/g, '<a href="https://orosvc.com/terms">https://orosvc.com/terms</a>');
}

function introAccent(brand: string): string {
  return /emporo/i.test(brand) ? "#1E40AF" : "#CA3500";
}

function introInline(text: string): string {
  return introLinkTerms(introEscape(text)).replace(/\n/g, "<br>");
}

/** One line of space between Kind regards and the logo. Other emails keep their own spacing. */
function introSignatureGap(brand: string): string {
  return `<div style="margin-top:24px">${emailSignatureHtml(mailCompany(brand))}</div>`;
}

function introParagraph(text: string): string {
  return `<p style="margin:0 0 16px">${introInline(text)}</p>`;
}

function introNoteItems(block: string): { label: string; rest: string }[] | null {
  const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const items: { label: string; rest: string }[] = [];
  for (const line of lines) {
    const match = introNoteLabel.exec(line);
    if (!match?.[1]) return null;
    items.push({ label: match[1], rest: match[2] ?? "" });
  }
  return items;
}

/** HTML for the same plain intro. Pat's text is escaped. Schedule letters use a different builder. */
export function introBodyToHtml(plainBody: string, brand: string): string {
  const blocks = plainBody.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const accent = introAccent(brand);
  const parts: string[] = [];
  const described: string[] = [];
  let describing = false;
  let listing = false;
  let signed = false;
  const closeList = () => {
    if (!listing) return;
    parts.push("</ul>");
    listing = false;
  };
  const flushBox = () => {
    if (described.length === 0) return;
    const inner = described
      .map((text, index) => `<p style="margin:${index === 0 ? "0" : "12px 0 0"}">${introInline(text)}</p>`)
      .join("");
    parts.push(`<div style="background:#f4f4f5;border-left:3px solid ${accent};padding:12px 16px;margin:0 0 16px">${inner}</div>`);
    described.length = 0;
  };
  const openList = (items: { label: string; rest: string }[]) => {
    flushBox();
    describing = false;
    if (!listing) {
      parts.push('<ul style="margin:0 0 16px;padding-left:20px">');
      listing = true;
    }
    for (const item of items) {
      parts.push(`<li style="margin:0 0 8px"><b>${introEscape(item.label)}:</b> ${introInline(item.rest)}</li>`);
    }
  };
  for (let index = 0; index < blocks.length; index += 1) {
    const trimmed = blocks[index]?.trim() ?? "";
    if (!trimmed) continue;
    if (/^Kind regards,/i.test(trimmed)) {
      flushBox();
      closeList();
      const kept = stripTextSignature(blocks.slice(index).join("\n\n")).trim();
      if (kept) parts.push(`<div style="margin-top:8px">${introInline(kept)}</div>`);
      parts.push(introSignatureGap(brand));
      describing = false;
      signed = true;
      break;
    }
    const notes = introNoteItems(trimmed);
    const closes = /will be in touch/i.test(trimmed) || /we've booked/i.test(trimmed);
    if (describing && (closes || notes)) {
      flushBox();
      describing = false;
    }
    if (notes) {
      openList(notes);
      continue;
    }
    closeList();
    if (describing) {
      described.push(trimmed);
      continue;
    }
    parts.push(introParagraph(trimmed));
    if (/repair at [^\n]*:\s*$/i.test(trimmed)) describing = true;
  }
  flushBox();
  closeList();
  if (!signed) parts.push(introSignatureGap(brand));
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">${parts.join("")}</div>`;
}

export function introBody(preview: IntroPreview, name: string, details?: Partial<JobDetails> | null): string {
  const greeting = introGreeting(preview.tenants.length > 0 ? preview.tenants : [{ name, email: "" }]);
  const brand = preview.brand || businessLabel(preview.business);
  const agency = introAgencyBit(preview.pmAgency);
  const company = preview.business === "emporo" ? "Emporo Plumbing Pty Ltd" : "Emoro Building Pty Ltd";
  const email = preview.business === "emporo" ? "info.emporo@orosvc.com" : "info.emoro@orosvc.com";
  const abn = preview.business === "emporo" ? "ABN 63 695 532 944" : "ABN 36 695 596 019";
  return [
    greeting,
    "",
    `We hope you're having a great week. We're ${brand}, and your property manager${agency} has kindly asked us to look after a repair at ${preview.address}:`,
    "",
    formatWorkList(preview.desc),
    ...introDetailLines(details),
    "",
    "Our tradie will be in touch soon to arrange a time that works for you. To help everything go smoothly, we'd be grateful for your help with a few things:",
    "",
    ...introHelpNotes,
    "",
    "Our full terms are available at https://orosvc.com/terms.",
    "",
    "If you have any questions at all, please feel free to reply to this email.",
    "",
    "Kind regards,",
    brand,
    "",
    company,
    "P  0430 016 655",
    `E  ${email}`,
    "W  www.orosvc.com",
    abn,
  ].join("\n");
}

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A single address, or null when it is blank or not an email. */
export function introEmailAddress(value: string): string | null {
  const email = value.replace(/[\u0000-\u001F]+/g, "").trim().slice(0, 120);
  if (!email || /\s/.test(email) || !emailShape.test(email)) return null;
  return email;
}

export type IntroDraftField = "subject" | "recipients" | "extra" | "body";

export type IntroDraftIssue = { field: IntroDraftField; message: string };

/** First problem with an edited intro. The default wording is not involved. */
export function introDraftIssue(input: {
  subject: string;
  body: string;
  checked: Array<{ email: string }>;
  extra: string;
}): IntroDraftIssue | null {
  if (!input.subject.trim()) return { field: "subject", message: "Enter a subject." };
  const extra = input.extra.trim();
  if (extra && !introEmailAddress(extra)) return { field: "extra", message: "That email is not valid." };
  const chosen = input.checked.some((row) => introEmailAddress(row.email));
  if (!chosen && !extra) return { field: "recipients", message: "Choose at least one email." };
  if (!input.body.trim()) return { field: "body", message: "Enter the email." };
  return null;
}

/** The intro email left this phone. Rewinding must not pretend it was unsent. */
export function introEmailWasSent(status: string): boolean {
  return status === "sent" || status === "queued" || status === "alreadySent";
}

export const introLandingNoticeKey = "oro-intro-landing";

/** Shown on Schedule after Send, skip, or a queued intro. */
export function introLandingNotice(status: string, message: string): string {
  if (status === "sent") return "Intro email sent.";
  return introStatusText(status, message);
}

export const noEmailIntroNotice = "No email address. Intro email skipped.";

export function introStatusText(status: string, message: string): string {
  if (status === "sent") return "Sent.";
  if (status === "queued") {
    return "Queued for the next 07:30 Melbourne time. Intro emails go out from 07:30 to 17:30 Melbourne time, including weekends.";
  }
  if (status === "skipped") return "Skipped.";
  if (status === "alreadySent") return "Already sent.";
  if (status === "failed") return message || "The intro email was not sent.";
  return message || status;
}
