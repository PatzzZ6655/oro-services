import { melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";
import { companySignOff, type QuoteCompany } from "@/lib/platform/billing/quote-mail";

/** Make's Reminder Date is the date printed on the tax invoice plus 45 days. The due date is not used. */
export const reminderDaysAfterIssue = 45;

/** Stage 1 and Stage 2 get one platform reminder this many days after the issue date. */
export const stageReminderDaysAfterIssue = 14;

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

/** Stage 1 and Stage 2 only. Deposit is never reminded. 14 days after the issue date, once. */
export function stageReminderIsDue(input: { type: string; issueDate: string; sentAt?: string; today: string; sent: boolean; paid: boolean; reminded: boolean }): boolean {
  if ((input.type !== "stage1" && input.type !== "stage2") || !input.sent || input.paid || input.reminded) return false;
  const issued = reminderIssueDate({ issueDate: input.issueDate, sentAt: input.sentAt ?? "" });
  if (!issued) return false;
  return daysAfterDue(issued, input.today) >= stageReminderDaysAfterIssue;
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
  messageId?: string;
  emailSubject?: string;
};

/** Final stays with Make for real jobs. Stage 1 and Stage 2 can send when stage reminders are on. Deposit never sends. */
export function classifyReminder(row: ReminderCandidate, today: string, live: boolean, stageReminders = false): { action: "send" } | { action: "skip"; reason: string } {
  if (row.paid) return { action: "skip", reason: "paid" };
  if (row.reminded) return { action: "skip", reason: "already reminded" };
  if (!row.sent) return { action: "skip", reason: "not sent" };
  if (row.type === "deposit") return { action: "skip", reason: "deposit is not reminded" };
  if (row.type === "stage1" || row.type === "stage2") {
    if (!stageReminderIsDue({ type: row.type, issueDate: row.issueDate, sentAt: row.sentAt, today, sent: row.sent, paid: row.paid, reminded: row.reminded })) {
      return { action: "skip", reason: "not due yet" };
    }
    if (!row.testJob && !stageReminders) return { action: "skip", reason: "stage reminders are off" };
    void live;
    return { action: "send" };
  }
  if (row.type !== "final") return { action: "skip", reason: "not a final invoice" };
  if (!reminderIsDue({ type: row.type, issueDate: row.issueDate, sentAt: row.sentAt, today, sent: row.sent, paid: row.paid, reminded: row.reminded })) {
    return { action: "skip", reason: "not due yet" };
  }
  if (!row.testJob) return { action: "skip", reason: "Make sends payment reminders" };
  void live;
  return { action: "send" };
}

/** Make 5463781 and 7889255 send payment reminders. This sender never emails a real job. */
export function reminderCompanyCopy(business: QuoteCompany): string {
  return business === "emporo" ? "info.emporo@orosvc.com" : "info.emoro@orosvc.com";
}

/** TEST mail stays on the test inbox with no copy. A real stage reminder goes to the same PM as the invoice, with no copy. */
export function reminderSendTarget(input: { testJob: boolean; live: boolean; business: QuoteCompany; pmEmail: string; stage?: boolean }): { to: string; cc: string } | { blocked: string } {
  if (input.testJob) return { to: invoiceTestRecipient, cc: "" };
  if (input.stage) {
    const email = input.pmEmail.replace(/[\s,;]+/g, " ").trim().split(" ").find((part) => part.includes("@")) ?? "";
    if (!email.includes("@")) return { blocked: "This job has no property manager email. Nothing was sent." };
    void input.business;
    return { to: email, cc: "" };
  }
  void input.live;
  void input.pmEmail;
  void input.business;
  return { blocked: "Make sends payment reminders. Nothing was sent." };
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

/** Make's overdue letter, adapted so it names the stage. Deposit is not used here. */
export function stageReminderEmail(input: { business: QuoteCompany; number: string; address: string; stage: "stage1" | "stage2" }): { subject: string; text: string } {
  const company = companySignOff(input.business);
  const place = input.address.replace(/\s+/g, " ").trim() || "the property";
  const number = input.number.trim() || "the invoice";
  const which = input.stage === "stage2" ? "Stage 2" : "Stage 1";
  const text = [
    "Hi there,",
    "This is a gentle reminder that the following stage invoice has now passed its due date and remains unpaid:",
    "",
    "Invoice ID:",
    number,
    "Address:",
    place,
    "",
    `This reminder is for the ${which} payment. Later invoices for this job are separate.`,
    "",
    "Could you please review this and arrange for payment at your earliest convenience? If you have any questions or need another copy of the invoice, just let us know.",
    "",
    "Kind regards,",
    company,
  ].join("\n");
  return {
    subject: `Stage Invoice Payment Overdue ${number}_${place}_${company}`,
    text,
  };
}

/** Reply on the invoice email when its message id was stored. Otherwise use the stage subject. */
export function stageReminderSubject(input: { fallback: string; emailSubject: string; messageId: string }): { subject: string; inReplyTo: string; references: string } {
  const messageId = input.messageId.trim();
  const original = input.emailSubject.replace(/[\r\n]+/g, " ").trim();
  if (!messageId || !original) return { subject: input.fallback, inReplyTo: "", references: "" };
  const subject = /^re:/i.test(original) ? original : `Re: ${original}`;
  return { subject, inReplyTo: messageId, references: messageId };
}
