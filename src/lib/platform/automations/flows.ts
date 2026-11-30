import { planActions } from "@/lib/platform/automations/actions";
import type { FlowResult, PlannedAction } from "@/lib/platform/automations/types";

export type InvoiceShadow = {
  id: string;
  business: "emoro" | "emporo";
  invoiceNumber: string;
  status: string;
  issueDate: string;
  address: string;
  pmEmail: string;
  reminderSent: boolean;
};

export type IntroShadow = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  brand: string;
  status: string;
  description: string;
  tenantEmail: string;
  tenantName: string;
};

export type LeaveShadow = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  outcome: "return" | "complete";
  rework: boolean;
  observedStatus: string;
};

const finalStatus = "Sent (Final Tax Invoice)";

function addDays(day: string, days: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day.trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function reminderDate(issueDate: string): string | null {
  return addDays(issueDate, 45);
}

/** Reminder Date is a date-only value, which Make compares as 00:00 UTC. */
export function reminderBeforeNow(issueDate: string, asOf: string): boolean {
  const due = reminderDate(issueDate);
  if (!due) return false;
  const dueAt = Date.parse(`${due}T00:00:00.000Z`);
  const trimmed = asOf.trim();
  const now = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? Date.parse(`${trimmed}T00:00:00.000Z`) + 86_400_000 - 1 : Date.parse(trimmed);
  return Number.isFinite(dueAt) && Number.isFinite(now) && dueAt < now;
}

const reminderClose = "Could you please review this and arrange for payment at your earliest convenience? If you have any questions or need another copy of the invoice, just let us know.\n\nKind regards,\n";

/** Verbatim bodies from Make 5463781 (Emoro) and 7889255 (Emporo). */
export function reminderBody(business: "emoro" | "emporo", invoiceNumber: string, address: string): string {
  const greeting = business === "emoro" ? "Hi there, " : "Dear Team, ";
  const signoff = business === "emoro" ? "Emoro Building " : "Emporo Plumbing";
  return `${greeting}\nThis is a gentle reminder that the following invoice has now passed its due date and remains unpaid:\n\nInvoice ID: \n${invoiceNumber}\nAddress: \n${address}\n\n${reminderClose}${signoff}`;
}

function brand(business: "emoro" | "emporo"): string {
  return business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
}

function inbox(business: "emoro" | "emporo"): string {
  return business === "emoro" ? "info.emoro@orosvc.com" : "info.emporo@orosvc.com";
}

export function overdueEligible(row: InvoiceShadow, asOf: string): boolean {
  const email = row.pmEmail.trim();
  return row.status === finalStatus && reminderBeforeNow(row.issueDate, asOf) && email.includes("@");
}

/** Make scenario 5463781 (Emoro) and 7889255 (Emporo): daily, no hook. */
export function overdueActions(row: InvoiceShadow, asOf: string): PlannedAction[] {
  if (row.reminderSent || !overdueEligible(row, asOf)) return [];
  const email = row.pmEmail.trim();
  const company = brand(row.business);
  return planActions([
    {
      type: "email",
      summary: `Payment reminder for ${row.invoiceNumber}`,
      payload: {
        to: email,
        bcc: inbox(row.business),
        subject: `Invoice Payment Reminder_${row.address}_${company}`,
        body: reminderBody(row.business, row.invoiceNumber, row.address),
      },
    },
    {
      type: "notion-mirror",
      summary: "Would tick reminder send",
      payload: { page: row.id, field: "reminder send", value: "true" },
    },
  ]);
}

/** Make scenario 8728051, daily at 08:00 Melbourne, no hook. */
export function introActions(row: IntroShadow): PlannedAction[] {
  const email = row.tenantEmail.trim();
  const description = row.description.trim();
  if (row.status !== "queued" || !description || !email.includes("@")) return [];
  return planActions([
    {
      type: "email",
      summary: `Intro email for ${row.address}`,
      payload: {
        to: email,
        subject: `Repair Request At ${row.address} – ${row.brand || brand(row.business)}`,
        body: description,
      },
    },
    {
      type: "notion-mirror",
      summary: "Would mark the intro email sent",
      payload: { page: row.id, field: "Intro Email status", value: "sent" },
    },
  ]);
}

/**
 * Decision only from the Leave shortcut payload. Make scenario 8699248 is not replayed.
 * A complete outcome writes the job. A return visit writes the visit outcome only.
 * Rework does not change either write, and this scenario does not draft a tax invoice.
 */
export function leaveActions(row: LeaveShadow): PlannedAction[] {
  if (row.outcome === "return") {
    return planActions([
      {
        type: "notion-mirror",
        summary: "Would mark the open visit as return visit needed",
        payload: { page: row.id, field: "Visit Outcome", value: "Return visit needed" },
      },
    ]);
  }
  return planActions([
    {
      type: "notion-mirror",
      summary: "Would mark the job finish",
      payload: { page: row.id, field: "Status", value: "Mark as Job Finish" },
    },
    {
      type: "notion-mirror",
      summary: "Would set Completed At",
      payload: { page: row.id, field: "Completed At", value: "leave time" },
    },
  ]);
}

export function runShadow(input: {
  asOf: string;
  invoices: readonly InvoiceShadow[];
  intros: readonly IntroShadow[];
  leaves: readonly LeaveShadow[];
}): FlowResult[] {
  const results: FlowResult[] = [];
  for (const row of input.invoices) {
    results.push({ id: row.id, flow: "invoice-overdue-reminder", actions: overdueActions(row, input.asOf), errors: [] });
  }
  for (const row of input.intros) {
    results.push({ id: row.id, flow: "intro-email-decision", actions: introActions(row), errors: [] });
  }
  for (const row of input.leaves) {
    results.push({ id: row.id, flow: "leave-completion-decision", actions: leaveActions(row), errors: [] });
  }
  return results;
}
