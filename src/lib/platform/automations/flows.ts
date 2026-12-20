import { finishStatus } from "@/lib/job-status/map";
import { planActions } from "@/lib/platform/automations/actions";
import { australianSmsNumber } from "@/lib/sms-link";
import type { FlowResult, PlannedAction, ShadowAction } from "@/lib/platform/automations/types";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

export type InvoiceShadow = {
  id: string;
  business: "emoro" | "emporo";
  invoiceNumber: string;
  status: string;
  issueDate: string;
  address: string;
  pmEmail: string;
  reminderSent: boolean;
  /** Tenant follow-up flag. The reminder does not read it. */
  needsFollowUp?: boolean;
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
  const description = withoutScreenshotNote(row.description);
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
      payload: { page: row.id, field: "Status", value: finishStatus },
    },
    {
      type: "notion-mirror",
      summary: "Would set Completed At",
      payload: { page: row.id, field: "Completed At", value: "leave time" },
    },
  ]);
}

export type ScheduleTenant = { name: string; phone: string };

export type ScheduleShadow = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  scheduledStart: string;
  scheduledEnd: string;
  /** Rollup fallback when the job has no Contacts name. */
  contactName: string;
  contactPhone: string;
  tenants: ScheduleTenant[];
  jobDescription: string;
  priority: string;
  recipient: string;
  calendarEventId: string;
  emailThreadId: string;
  scheduleEmailSent: boolean;
};

/** The calendar half of Make 5465627 / 7835663. All-day visits use a date, not a clock time. */
export function calendarEventAction(input: {
  business: "emoro" | "emporo";
  address: string;
  start: string;
  end: string;
  eventId: string;
  description: string;
  allDay?: boolean;
}): ShadowAction {
  const calendar = scheduleCalendars[input.business];
  const colour = scheduleColors[input.business];
  const updating = input.eventId.trim().length > 0;
  return {
    type: "calendar",
    summary: updating ? "Would update the calendar event" : "Would create the calendar event",
    payload: {
      action: updating ? "update" : "create",
      calendar,
      ...(updating ? { event: input.eventId.trim() } : {}),
      summary: `${input.address}_${updating ? "Schedule Updated" : "Schedule Created"}`,
      location: input.address,
      start: input.start,
      end: input.end,
      description: input.description,
      ...(updating ? {} : { visibility: "default", transparency: "opaque" }),
      ...(input.allDay ? { allDay: "true" } : {}),
      colorId: colour,
      reminderMethod: "popup",
      reminderMinutes: scheduleReminderMinutes,
    },
  };
}

export const scheduleCalendars = {
  emoro: "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com",
  emporo: "c_07c83fe3717a456f6c0bcc881ed4f4583d4ece64faadf992026db9c5df28c10d@group.calendar.google.com",
} as const;

/** Google Calendar colour ids. 6 is Tangerine. 9 is Blueberry, closest to the Emporo blue. */
export const scheduleColors = { emoro: "6", emporo: "9" } as const;

/** No free origin-to-site travel time is available, so the popup is a fixed 60 minutes. */
export const scheduleReminderMinutes = "60";

const scheduleFallbackRecipient = "zhuyubskl@gmail.com";

export function addHours(start: string, hours: number): string {
  const trimmed = start.trim();
  const instant = Date.parse(trimmed);
  if (!Number.isFinite(instant)) return trimmed;
  const next = new Date(instant + hours * 3_600_000);
  const zoned = /([+-]\d{2}:\d{2})$/.exec(trimmed);
  if (!zoned) return next.toISOString();
  const offset = zoned[1];
  const sign = offset.startsWith("-") ? -1 : 1;
  const [hour, minute] = offset.slice(1).split(":").map(Number);
  const shifted = new Date(next.getTime() + sign * ((hour * 60) + minute) * 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}.000${offset}`;
}

export function scheduleEnd(row: Pick<ScheduleShadow, "scheduledStart" | "scheduledEnd">): string {
  return row.scheduledEnd.trim() || addHours(row.scheduledStart, 1);
}

/** Unknown, Unknow, or Vacant, with an optional star. */
export function placeholderContactName(name: string): boolean {
  return /^(unknown|unknow|vacant)\s*\*?$/i.test(name.trim());
}

/** Subscriber digits are all one digit, such as 0400 000 000 or 0411 111 111. */
export function placeholderContactPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return false;
  let local = digits.startsWith("61") ? `0${digits.slice(2)}` : digits;
  if (!local.startsWith("0") && local.length === 9) local = `0${local}`;
  const subscriber = local.length >= 8 ? local.slice(-8) : local;
  return subscriber.length >= 6 && /^(\d)\1+$/.test(subscriber);
}

export function visibleScheduleTenants(row: Pick<ScheduleShadow, "tenants" | "contactName" | "contactPhone">): ScheduleTenant[] {
  const linked = row.tenants.filter((tenant) => tenant.name.trim() || tenant.phone.trim());
  const source = linked.length > 0 ? linked : [{ name: row.contactName, phone: row.contactPhone }];
  return source.filter((tenant) => {
    const name = tenant.name.trim();
    const phone = tenant.phone.trim();
    if (!name && !phone) return false;
    if (name && placeholderContactName(name)) return false;
    if (phone && placeholderContactPhone(phone)) return false;
    return true;
  });
}

export function scheduleEventBody(row: Pick<ScheduleShadow, "id" | "address" | "tenants" | "contactName" | "contactPhone" | "jobDescription" | "priority">): string {
  const lines: string[] = [];
  const address = row.address.trim();
  if (address) lines.push(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`);
  const people = visibleScheduleTenants(row);
  if (people.length > 0) {
    if (lines.length > 0) lines.push("");
    for (const person of people) {
      const name = person.name.trim();
      const phone = person.phone.trim();
      const who = [name, phone].filter(Boolean).join(" — ");
      if (who) lines.push(who);
      if (phone && australianSmsNumber(phone)) lines.push(`https://www.orosvc.com/sms?to=${encodeURIComponent(phone)}`);
    }
  }
  const work = row.jobDescription.trim();
  if (work) {
    if (lines.length > 0) lines.push("");
    lines.push(work);
  }
  const priority = row.priority.trim();
  if (priority) {
    if (lines.length > 0) lines.push("");
    lines.push(`Priority: ${priority}`);
  }
  if (lines.length > 0) lines.push("");
  const job = row.id.replace(/-/g, "").trim();
  lines.push(`Depart: https://www.orosvc.com/jobs/depart${job ? `?job=${encodeURIComponent(job)}` : ""}`);
  lines.push("Leave: https://www.orosvc.com/jobs/leave");
  lines.push(`Photos: https://www.orosvc.com/jobs/photos${job ? `?job=${encodeURIComponent(job)}` : ""}`);
  const page = row.id.replace(/-/g, "").trim();
  if (page) {
    if (lines.length > 0) lines.push("");
    lines.push(`https://www.notion.so/${page}`);
  }
  return lines.join("\n");
}

/** Legacy email only. A threaded job is left to the separate schedule-email scenarios. */
export function scheduleEmailEligible(row: ScheduleShadow): boolean {
  if (row.emailThreadId.trim()) return false;
  if (row.business === "emoro" && row.scheduleEmailSent) return false;
  return true;
}

export function scheduleEmailBody(row: ScheduleShadow, start: string, end: string): string {
  if (row.business === "emoro") {
    return `Confirmation: New Schedule Added to Emoro Building Calendar.\n\nStart Date/Time: ${start}\nEnd Date/Time: \n${end}`;
  }
  return `Confirmation: New Schedule Added to Emporo Plumbing Calendar. \n\nStart Date/Time:   \n${start}\nEnd Date/Time:   \n${end}`;
}

/** Make 5465627 (Emoro) and 7835663 (Emporo). Polls every 6 hours. Not replayed. */
export function scheduleActions(row: ScheduleShadow): PlannedAction[] {
  const start = row.scheduledStart.trim();
  if (!start) return [];
  const end = scheduleEnd(row);
  const address = row.address;
  const description = scheduleEventBody(row);
  const actions: ShadowAction[] = [
    calendarEventAction({
      business: row.business,
      address,
      start,
      end,
      eventId: row.calendarEventId,
      description,
    }),
  ];
  if (row.calendarEventId.trim()) return planActions(actions);
  if (scheduleEmailEligible(row)) {
    const company = brand(row.business);
    const subject = row.business === "emoro" ? `Job Scheduled_ ${address}_${company}` : `Job Scheduled_${address}_${company}`;
    actions.push(
      {
        type: "email",
        summary: `Schedule confirmation for ${address}`,
        payload: {
          to: row.recipient.trim() || scheduleFallbackRecipient,
          bcc: inbox(row.business),
          subject,
          body: scheduleEmailBody(row, start, end),
        },
      },
      {
        type: "notion-mirror",
        summary: "Would store the calendar event id",
        payload: { page: row.id, field: "Google Calendar Event ID", value: "created event id" },
      },
      {
        type: "notion-mirror",
        summary: "Would tick scheduled email send",
        payload: { page: row.id, field: "Scheduled Email Send", value: "true" },
      },
    );
  }
  return planActions(actions);
}

export function runShadow(input: {
  asOf: string;
  invoices: readonly InvoiceShadow[];
  intros: readonly IntroShadow[];
  leaves: readonly LeaveShadow[];
  schedules?: readonly ScheduleShadow[];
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
  for (const row of input.schedules ?? []) {
    results.push({ id: row.id, flow: "schedule-calendar", actions: scheduleActions(row), errors: [] });
  }
  return results;
}
