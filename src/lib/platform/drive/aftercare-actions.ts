import { aftercareDates } from "@/lib/platform/fields";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";
import { quoteDecisionFolders } from "@/lib/platform/drive/quote-decision";

/** Off unless the env is exactly 1. The older aftercare copy still requires the test mobile. */
export function nativeAftercareRunEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_AFTERCARE_RUN === "1";
}

/** Off unless the env is exactly 1. Real Emoro aftercare steps stay off. */
export function realAftercareRunEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_REAL_AFTERCARE_RUN === "1";
}

/** Off unless the env is exactly 1. Real 14-day letters stay off. */
export function realAftercareEmailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_REAL_AFTERCARE_EMAIL === "1";
}

/** The native flag is on, and the job is TEST or a real job with the real switch. */
export function aftercareRunOpen(env: Record<string, string | undefined>, testJob: boolean): boolean {
  if (!nativeAftercareRunEnabled(env)) return false;
  return testJob || realAftercareRunEnabled(env);
}

/** Off unless the env is exactly 1. Export and move of a variation that already exists. */
export function nativeVariationFileEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_VARIATION_FILE === "1";
}

/** Off unless the env is exactly 1. Real export and move stay off. */
export function realVariationFileEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_REAL_VARIATION_FILE === "1";
}

/** The native flag is on, and the job is TEST or a real job with the real switch. */
export function variationFileOpen(env: Record<string, string | undefined>, testJob: boolean): boolean {
  if (!nativeVariationFileEnabled(env)) return false;
  return testJob || realVariationFileEnabled(env);
}

export const aftercareTestInbox = "zhuyubskl@gmail.com";
export const aftercareRealInbox = "info.emoro@orosvc.com";

/** Warranty ticket template. It is copied, not edited. */
export const aftercareTicketTemplateId = "18qemsquMaHe4Ufp60CLvM2U43TAf2AenKUWHxrN6gLE";

/** Warrenty / Emoro Recently. The folder is not moved. */
export const aftercareTicketRecentFolder = "16YLa_A6IejEONs_ups_Kx3OS5-2s5dka";

/** Warrenty / Emoro Expired. The folder is not moved. */
export const aftercareExpiredFolder = "18RaEzxMveBxiueX2apl4ECXvAg_PO_Vv";

export const aftercareQuoteRecentFolder = recentQuoteFolder.emoro;
export const aftercareApprovedFolder = quoteDecisionFolders.emoro.approve;

export const aftercareQuoteSentStatus = "Pending Approved (aftercare)";
export const aftercareQuoteMoveStatus = "Approved (Webook)";
export const aftercareExpiredTrigger = "Expired_Webhook";

/** Live warranty columns. The moved checkbox keeps Notion's odd ending. */
export const aftercareTicketDocField = "Doc ID (aftercare ticket)";
export const aftercareTicketPdfField = "PDF ID (aftercare ticket)";
export const aftercareTicketUrlField = "URL (aftercare ticket)";
export const aftercareTicketMovedField = "PDF File Moved (aftercare ticket)e)";

/**
 * The #286 spec says expiry writes Aftercare Status "Expired".
 * That name is not an Aftercare Status option. "Expired" is a Warrenty Status option.
 * Aftercare Status stays "Expired_Webhook", which is a real option and the trigger.
 */
export const aftercareWarrantyExpiredStatus = "Expired";

export function aftercareTicketDocProperties(docId: string): Record<string, unknown> {
  return { [aftercareTicketDocField]: { rich_text: [{ type: "text", text: { content: docId } }] } };
}

export function aftercareTicketPdfProperties(pdfId: string, url: string): Record<string, unknown> {
  return {
    [aftercareTicketPdfField]: { rich_text: [{ type: "text", text: { content: pdfId } }] },
    [aftercareTicketUrlField]: { url },
  };
}

export function aftercareExpireProperties(): Record<string, unknown> {
  return {
    "Warrenty Status": { select: { name: aftercareWarrantyExpiredStatus } },
    [aftercareTicketMovedField]: { checkbox: true },
  };
}

export function aftercareTicketFileName(warrantyId: string, address: string, startDate: string): string {
  const safe = (value: string) => value.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  return `${safe(warrantyId)}_${safe(address)}_${safe(startDate)}_Emoro Building`;
}

export function aftercareTicketReplacements(input: { address: string; warrantyId: string; issueDate: string; expiryDate: string }): { oldText: string; newText: string }[] {
  return [
    { oldText: "property_address", newText: input.address },
    { oldText: "warranty_number", newText: input.warrantyId },
    { oldText: "issue_date", newText: input.issueDate },
    { oldText: "expiry_date", newText: input.expiryDate },
  ];
}

/** The approved-with-typo status, and the box still clear. */
export function aftercareQuoteMoveAllowed(status: string, moved: boolean): boolean {
  return status.trim() === aftercareQuoteMoveStatus && !moved;
}

/** The expiry trigger, and the ticket PDF not yet filed. */
export function aftercareExpireAllowed(status: string, moved: boolean): boolean {
  return status.trim() === aftercareExpiredTrigger && !moved;
}

/** 07:30 through 17:30 Melbourne, inclusive. */
export function aftercareReminderOpen(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "");
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? "");
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return false;
  const mins = hour * 60 + minute;
  return mins >= 7 * 60 + 30 && mins <= 17 * 60 + 30;
}

/** Start date whose reminder (start plus 2 years, minus 14 days) is this Melbourne day. */
export function warrantyStartForReminder(today: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today.trim());
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + 14);
  date.setUTCFullYear(date.getUTCFullYear() - 2);
  return date.toISOString().slice(0, 10);
}

export function aftercareReminderDue(startDate: string, today: string): boolean {
  const dates = aftercareDates(startDate);
  return Boolean(dates && dates.reminder === today.trim().slice(0, 10));
}

/** Internal letter. The subject keeps the trailing space. A real send uses the company inbox only when that switch is on. */
export function aftercareReminderLetter(address: string, real = false): { to: string; subject: string; text: string } {
  const place = address.replace(/\s+/g, " ").trim() || "the property";
  return {
    to: real ? aftercareRealInbox : aftercareTestInbox,
    subject: `Aftercare Reminder_${place}_Emoro Building `,
    text: `${place}_Aftercare service is due in 14 days`,
  };
}
