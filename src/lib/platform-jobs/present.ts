import { addCalendarDays } from "@/lib/appointments";
import type { MappedContact, MappedInvoice, MappedJob, MappedProperty, MappedQuote, MappedWarranty } from "@/lib/platform/map";
import { aftercareDates } from "@/lib/platform/fields";
import { followUpStatus } from "@/lib/platform-jobs/follow-up";
import { compareJobs, gstInc, type SampleInvoice, type SampleJob, type SampleQuote, type SampleWarranty, type ScanStatus } from "@/lib/platform-jobs/sample";

/**
 * The tax invoice allows 30 days. The property manager is reminded on day 45.
 * The Overdue colour starts once those 45 days have passed. The Notion due-date formula is not used.
 */
export const invoiceOverdueDays = 45;

export type BoardSource = {
  jobs: MappedJob[];
  contacts: MappedContact[];
  customers: MappedContact[];
  properties: MappedProperty[];
  quotes: MappedQuote[];
  invoices: MappedInvoice[];
  warranties: MappedWarranty[];
};

export type StatusGap = { status: string; count: number };

export type BoardRead = {
  jobs: SampleJob[];
  jobCounts: { emoro: number; emporo: number };
  notionJobCounts: { emoro: number; emporo: number };
  notionCounts: { jobs: number; contacts: number; customers: number; properties: number; quotes: number; invoices: number; warranties: number };
  scanCounts: Record<ScanStatus, number>;
  contactCounts: { has_contact: number; contact_pending: number; vacant_key_pickup: number };
  unmapped: StatusGap[];
};

function blankScanCounts(): Record<ScanStatus, number> {
  return {
    contacting_tenant: 0,
    scheduled: 0,
    in_progress: 0,
    to_invoice: 0,
    invoiced: 0,
    overdue: 0,
    paid: 0,
    follow_up: 0,
    other: 0,
  };
}

function calendarDay(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.slice(0, 10);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed);
}

function money(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

type InvoiceMoney = "overdue" | "open" | "paid";

function dueOn(invoice: MappedInvoice): string {
  const issued = calendarDay(invoice.issueDate);
  return issued ? addCalendarDays(issued, invoiceOverdueDays) : "";
}

function statusSaysOverdue(status: string): boolean {
  return /\boverdue\b/i.test(status) && !/\bnot overdue\b/i.test(status);
}

function invoiceMoney(invoice: MappedInvoice, today: string): InvoiceMoney {
  const status = invoice.status.trim().toLowerCase();
  if (invoice.paidDate.trim() || status === "paid" || status.startsWith("paid ")) return "paid";
  if (statusSaysOverdue(status)) return "overdue";
  const due = dueOn(invoice);
  if (due && due < today) return "overdue";
  return "open";
}

function workflowScan(status: string): ScanStatus | null {
  const name = status.trim();
  if (!name) return null;
  if (name === followUpStatus) return "follow_up";
  if (/contacting/i.test(name)) return "contacting_tenant";
  if (name.startsWith("In Progress")) return "in_progress";
  if (name === "Mark as Job Finish") return "to_invoice";
  if (name === "Invoicing" || name.startsWith("Invoicing ") || name.startsWith("Invoicing(") || name.startsWith("Invoicing_")) return "to_invoice";
  if (
    name === "New Work Order" ||
    name === "Time Confirming" ||
    name === "Job Key Appointing" ||
    name === "Quote (Approved)" ||
    name === "Awaiting Approval" ||
    name === "Return Visit" ||
    name.startsWith("Quoting") ||
    name.startsWith("Variation")
  ) {
    return "scheduled";
  }
  return null;
}

function chooseInvoice(invoices: MappedInvoice[], today: string): { invoice: MappedInvoice | null; money: InvoiceMoney | "none" } {
  if (invoices.length === 0) return { invoice: null, money: "none" };
  const ranked = invoices.map((invoice) => ({ invoice, money: invoiceMoney(invoice, today) }));
  const overdue = ranked.find((item) => item.money === "overdue");
  if (overdue) return { invoice: overdue.invoice, money: "overdue" };
  const open = ranked.find((item) => item.money === "open");
  if (open) return { invoice: open.invoice, money: "open" };
  const paid = [...ranked].sort((left, right) => calendarDay(right.invoice.paidDate).localeCompare(calendarDay(left.invoice.paidDate)))[0];
  return { invoice: paid?.invoice ?? null, money: paid ? "paid" : "none" };
}

function scanFor(status: string, money: InvoiceMoney | "none"): { scan: ScanStatus; mapped: boolean } {
  const workflow = workflowScan(status);
  if (money === "overdue") return { scan: "overdue", mapped: true };
  if (workflow === "to_invoice" && money === "open") return { scan: "invoiced", mapped: true };
  if (workflow === "to_invoice" && money === "paid") return { scan: "paid", mapped: true };
  if (workflow) return { scan: workflow, mapped: true };
  if (money === "open") return { scan: "invoiced", mapped: true };
  if (money === "paid") return { scan: "paid", mapped: true };
  return { scan: "other", mapped: false };
}

function chooseQuote(quotes: MappedQuote[]): MappedQuote | null {
  if (quotes.length === 0) return null;
  const approved = quotes.find((quote) => quote.status.trim().toLowerCase() === "approved");
  if (approved) return approved;
  return [...quotes].sort((left, right) => calendarDay(right.issueDate).localeCompare(calendarDay(left.issueDate)))[0] ?? null;
}

function toQuote(quote: MappedQuote | null): SampleQuote | null {
  if (!quote) return null;
  const amount = money(quote.quotedAmountExGst);
  return {
    number: quote.quoteNumber,
    status: quote.status,
    issueDate: calendarDay(quote.issueDate),
    amountExGst: amount ?? 0,
    note: quote.note,
  };
}

function toInvoice(invoice: MappedInvoice | null): SampleInvoice | null {
  if (!invoice) return null;
  const issued = calendarDay(invoice.issueDate);
  const amount = money(invoice.amountExGst);
  return {
    number: invoice.invoiceNumber,
    status: invoice.status,
    invoiceType: invoice.invoiceType,
    issueDate: issued,
    dueDate: dueOn(invoice),
    paidDate: calendarDay(invoice.paidDate),
    amountExGst: amount ?? 0,
  };
}

function toWarranty(warranty: MappedWarranty | null): SampleWarranty | null {
  if (!warranty) return null;
  const start = calendarDay(warranty.startDate);
  const computed = warranty.computed ?? aftercareDates(start);
  return {
    number: warranty.warrantyNumber,
    status: warranty.status,
    aftercareStage: warranty.aftercareStage,
    startDate: start,
    reminderDate: computed?.reminder ?? "",
    dueDate: computed?.due ?? "",
    endDate: computed?.end ?? "",
  };
}

function amountFor(invoice: SampleInvoice | null, quote: SampleQuote | null, totalInc: string): number | null {
  if (invoice && invoice.amountExGst) return gstInc(invoice.amountExGst);
  if (quote && quote.amountExGst) return gstInc(quote.amountExGst);
  return money(totalInc);
}

export function presentBoard(source: BoardSource, today: string): BoardRead {
  const contacts = new Map(source.contacts.map((contact) => [contact.notionId, contact]));
  const customers = new Map(source.customers.map((customer) => [customer.notionId, customer]));
  const properties = new Map(source.properties.map((property) => [property.notionId, property]));
  const quotesByJob = new Map<string, MappedQuote[]>();
  for (const quote of source.quotes) {
    if (!quote.jobId) continue;
    const list = quotesByJob.get(quote.jobId) ?? [];
    list.push(quote);
    quotesByJob.set(quote.jobId, list);
  }
  const invoicesByJob = new Map<string, MappedInvoice[]>();
  for (const invoice of source.invoices) {
    if (!invoice.jobId) continue;
    const list = invoicesByJob.get(invoice.jobId) ?? [];
    list.push(invoice);
    invoicesByJob.set(invoice.jobId, list);
  }
  const warrantyByJob = new Map<string, MappedWarranty>();
  for (const warranty of source.warranties) {
    if (!warranty.jobId) continue;
    const current = warrantyByJob.get(warranty.jobId);
    if (!current || calendarDay(warranty.startDate) >= calendarDay(current.startDate)) warrantyByJob.set(warranty.jobId, warranty);
  }

  const unmapped = new Map<string, number>();
  const scanCounts = blankScanCounts();
  const contactCounts = { has_contact: 0, contact_pending: 0, vacant_key_pickup: 0 };
  const jobCounts = { emoro: 0, emporo: 0 };
  const notionJobCounts = { emoro: 0, emporo: 0 };
  for (const job of source.jobs) notionJobCounts[job.business] += 1;
  const jobs: SampleJob[] = [];

  for (const job of source.jobs) {
    const linked = job.contactIds.map((id) => contacts.get(id)).filter((contact): contact is MappedContact => Boolean(contact));
    const tenant = linked.find((contact) => contact.role === "tenant") ?? linked[0];
    const customer = job.customerId ? customers.get(job.customerId) ?? contacts.get(job.customerId) : undefined;
    const property = job.propertyId ? properties.get(job.propertyId) : undefined;
    const chosen = chooseInvoice(invoicesByJob.get(job.notionId) ?? [], today);
    const quote = toQuote(chooseQuote(quotesByJob.get(job.notionId) ?? []));
    const invoice = toInvoice(chosen.invoice);
    const { scan, mapped } = scanFor(job.status, chosen.money);
    if (!mapped) {
      const label = job.status.trim() || "(blank)";
      unmapped.set(label, (unmapped.get(label) ?? 0) + 1);
    }
    scanCounts[scan] += 1;
    contactCounts[job.contactState] += 1;
    jobCounts[job.business] += 1;
    const vacant = job.contactState === "vacant_key_pickup";
    const pending = job.contactState === "contact_pending";
    const address = job.address.trim() || property?.address.trim() || "No address";
    jobs.push({
      id: job.notionId,
      business: job.business,
      address,
      tenantName: vacant ? "Vacant" : pending ? "Unknown" : tenant?.name || "No name",
      tenantPhone: vacant || pending ? "" : tenant?.phone || "",
      tenantEmail: vacant || pending ? "" : tenant?.email || "",
      notionStatus: job.status.trim() || "No status",
      scan,
      scheduledOn: calendarDay(job.scheduledAt),
      scheduledStart: job.scheduledAt,
      scheduledEnd: job.scheduledEnd,
      calendarEventId: job.googleCalendarEventId,
      emailThreadId: job.emailThreadId,
      propertyId: job.propertyId,
      pmName: customer?.name || "No agency",
      pmEmail: customer?.email || "",
      amountIncGst: amountFor(invoice, quote, job.totalCostIncGst),
      contactState: job.contactState,
      priority: job.priority,
      rework: job.rework,
      title: job.title,
      description: job.description.slice(0, 2000),
      completedOn: calendarDay(job.completedAt),
      departedOn: calendarDay(job.departedAt),
      keyPickupOn: calendarDay(job.keyPickupOn),
      keysReturned: job.keysReturned,
      keysReturnedOn: calendarDay(job.keysReturnedAt),
      keyEmailStatus: job.keyEmailStatus,
      neighbourName: "",
      neighbourContacted: job.neighbourContacted,
      neighbourContactedOn: calendarDay(job.neighbourContactedAt),
      quote,
      invoice,
      warranty: toWarranty(warrantyByJob.get(job.notionId) ?? null),
    });
  }

  jobs.sort(compareJobs);
  const gaps = [...unmapped.entries()]
    .map(([status, count]) => ({ status, count }))
    .sort((left, right) => right.count - left.count || left.status.localeCompare(right.status));

  return {
    jobs,
    jobCounts,
    notionJobCounts,
    notionCounts: {
      jobs: source.jobs.length,
      contacts: source.contacts.length,
      customers: source.customers.length,
      properties: source.properties.length,
      quotes: source.quotes.length,
      invoices: source.invoices.length,
      warranties: source.warranties.length,
    },
    scanCounts,
    contactCounts,
    unmapped: gaps,
  };
}
