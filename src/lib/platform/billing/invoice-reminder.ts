import { melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";
import { companySignOff, type QuoteCompany } from "@/lib/platform/billing/quote-mail";

/** Make's Reminder Date is the date printed on the tax invoice plus 45 days. The due date is not used. */
export const reminderDaysAfterIssue = 45;

function parts(iso: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whole Melbourne dates. Negative when today is still before the due date. */
export function daysAfterDue(dueDate: string, today: string): number {
  const due = parts(dueDate);
  const now = parts(today);
  if (!due || !now) return 0;
  const start = Date.UTC(due[0], due[1] - 1, due[2]);
  const end = Date.UTC(now[0], now[1] - 1, now[2]);
  return Math.round((end - start) / 86_400_000);
}

/** Shown on a sent, unpaid invoice once the due date has passed. Paid invoices are not overdue. */
export function overdueLabel(input: { dueDate: string; today: string; sent: boolean; paid: boolean }): string {
  if (!input.sent || input.paid) return "";
  const days = daysAfterDue(input.dueDate, input.today);
  if (days < 1) return "";
  return `Overdue ${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * The date printed on the tax invoice. If that date was never stored, the
 * Melbourne calendar day the invoice was sent is used. If neither exists,
 * the reminder is not due.
 */
export function reminderIssueDate(input: { issueDate: string; sentAt: string }): string {
  const issued = input.issueDate.trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(issued)) return issued;
  const sent = input.sentAt.trim();
  if (!sent) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(sent)) return sent;
  const parsed = Date.parse(sent);
  if (!Number.isFinite(parsed)) return "";
  return melbourneIssueDate(new Date(parsed));
}

/**
 * Make searches only Status "Sent (Final Tax Invoice)", reminder send still off,
 * and Reminder Date (issue date plus 45 days) on or before today.
 * Deposit, Stage, and General are not reminded. The due date is not used.
 */
export function reminderIsDue(input: { type: string; issueDate: string; sentAt?: string; today: string; sent: boolean; paid: boolean; reminded: boolean }): boolean {
  if (input.type !== "final" || !input.sent || input.paid || input.reminded) return false;
  const issued = reminderIssueDate({ issueDate: input.issueDate, sentAt: input.sentAt ?? "" });
  if (!issued) return false;
  return daysAfterDue(issued, input.today) >= reminderDaysAfterIssue;
}

export function maskEmail(email: string): string {
  const [user, host] = email.split("@");
  if (!user || !host) return "***";
  return `${user.slice(0, 1)}***@${host.slice(0, 1)}***`;
}

export type ReminderCandidate = {
  id: string;
  number: string;
  business: QuoteCompany;
  jobId: string;
  address: string;
  issueDate: string;
  sentAt: string;
  type: string;
  sent: boolean;
  paid: boolean;
  reminded: boolean;
  testJob: boolean;
};

/** Final, sent, unpaid, and on or after the issue date plus 45 days. A real job is skipped while the invoice switch is off. */
export function classifyReminder(row: ReminderCandidate, today: string, live: boolean): { action: "send" } | { action: "skip"; reason: string } {
  if (row.paid) return { action: "skip", reason: "paid" };
  if (row.reminded) return { action: "skip", reason: "already reminded" };
  if (!row.sent) return { action: "skip", reason: "not sent" };
  if (row.type !== "final") return { action: "skip", reason: "not a final invoice" };
  if (!reminderIsDue({ type: row.type, issueDate: row.issueDate, sentAt: row.sentAt, today, sent: row.sent, paid: row.paid, reminded: row.reminded })) {
    return { action: "skip", reason: "not due yet" };
  }
  if (!row.testJob && !live) return { action: "skip", reason: "real invoices are off" };
  return { action: "send" };
}

/** The live reminder text. Emoro says "Hi there,". Emporo says "Dear Team,". The unused Gmail draft is not used. */
export function reminderCompanyCopy(business: QuoteCompany): string {
  return business === "emporo" ? "info.emporo@orosvc.com" : "info.emoro@orosvc.com";
}

/** TEST mail stays on the test inbox with no copy. A real reminder goes to the PM and copies the company inbox. */
export function reminderSendTarget(input: { testJob: boolean; live: boolean; business: QuoteCompany; pmEmail: string }): { to: string; cc: string } | { blocked: string } {
  if (input.testJob) return { to: invoiceTestRecipient, cc: "" };
  if (!input.live) return { blocked: "A real job is not reminded from here. Nothing was sent." };
  const email = input.pmEmail.replace(/[\r\n]+/g, " ").trim();
  if (!email.includes("@")) return { blocked: "This job has no property manager email. Nothing was sent." };
  return { to: email, cc: reminderCompanyCopy(input.business) };
}

export function reminderEmail(input: { business: QuoteCompany; number: string; address: string }): { to: string; subject: string; text: string } {
  const company = companySignOff(input.business);
  const hello = input.business === "emporo" ? "Dear Team," : "Hi there,";
  const place = input.address.replace(/\s+/g, " ").trim() || "the property";
  const number = input.number.trim() || "the invoice";
  const text = [
    hello,
    "This is a gentle reminder that the following invoice has now passed its due date and remains unpaid:",
    "",
    "Invoice ID:",
    number,
    "Address:",
    place,
    "",
    "Could you please review this and arrange for payment at your earliest convenience? If you have any questions or need another copy of the invoice, just let us know.",
    "",
    "Kind regards,",
    company,
  ].join("\n");
  return {
    to: invoiceTestRecipient,
    subject: `Invoice Payment Overdue ${number}_${place}_${company}`,
    text,
  };
}
