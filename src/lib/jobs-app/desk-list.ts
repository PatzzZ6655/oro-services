import type { Business } from "@/lib/jobs-app/types";
import { listSearchMatches } from "@/lib/jobs-app/list-search";
import { invoiceAmountInc, quoteAmountInc } from "@/lib/jobs-app/notion-money";
import { mapStatus, type MainStatus } from "@/lib/job-status/map";
import { placeholderKind } from "@/lib/platform/fields";
import { withoutScreenshotNote, workListLines } from "@/lib/jobs-app/tenant-text";

export const deskMainOrder: readonly MainStatus[] = ["new", "contacting", "quoting", "in_progress", "finished", "invoicing", "complete", "closed"];

/** English-only chips on /jobs/list. The staff home keeps the bilingual mainStatusLabels. */
export const deskMainLabels: Record<MainStatus, string> = {
  new: "New",
  contacting: "Contacting Tenant",
  quoting: "Quoting",
  in_progress: "In Progress",
  finished: "Finished, to invoice",
  invoicing: "Invoicing",
  complete: "Complete",
  closed: "Closed",
};

/** Same pills on the desktop list and the staff home. */
export const deskMainTone: Record<MainStatus, string> = {
  new: "bg-slate-200 text-slate-800",
  contacting: "bg-amber-100 text-amber-950",
  quoting: "bg-sky-100 text-sky-950",
  in_progress: "bg-violet-100 text-violet-950",
  finished: "bg-brand-orange-soft text-brand-orange-ink",
  invoicing: "bg-teal-100 text-teal-950",
  complete: "bg-emerald-100 text-emerald-950",
  closed: "bg-stone-200 text-stone-900",
};

/** Left bar beside the same main-status pill. */
export const deskMainBar: Record<MainStatus, string> = {
  new: "bg-slate-400",
  contacting: "bg-amber-500",
  quoting: "bg-sky-600",
  in_progress: "bg-violet-600",
  finished: "bg-brand-orange",
  invoicing: "bg-teal-700",
  complete: "bg-emerald-700",
  closed: "bg-stone-400",
};

export function deskMainOf(status: string): MainStatus | "" {
  return mapStatus(status)?.main ?? "";
}

export type DeskMainSource = {
  status: string;
  operationalWorkflow?:import("@/lib/platform/workflow/display").OperationalDisplay;
};

/**
 * Displayed main status for the desktop list. The pill, left colour bar,
 * filter chip, and status sort all read this same bucket from the stored status.
 * Contacting Tenant stays Contacting Tenant even when a quote is already open.
 */
export function deskMainShown(row: DeskMainSource): MainStatus | "" {
  if(row.operationalWorkflow?.needsAction)return "in_progress";
  return deskMainOf(row.status);
}

/** Recompute the displayed main status after the stored status changes. */
export function deskRowShown<T extends DeskMainSource & { main: MainStatus | "" }>(row: T): T {
  return { ...row, main: deskMainShown(row) };
}

export function deskRowsShown<T extends DeskMainSource & { main: MainStatus | "" }>(rows: readonly T[]): T[] {
  return rows.map((row) => deskRowShown(row));
}

/** The list and the open drawer share this row. A saved status has to replace both the grey label and the pill. */
export function deskRowWithStatus<T extends DeskMainSource & { main: MainStatus | "" }>(row: T, status: string): T {
  return deskRowShown({ ...row, status });
}

export function deskRowsWithStatus<T extends DeskMainSource & { jobId: string; main: MainStatus | "" }>(
  rows: readonly T[],
  jobId: string,
  status: string,
): T[] {
  const id = jobId.replace(/-/g, "");
  return rows.map((row) => (row.jobId.replace(/-/g, "") === id ? deskRowWithStatus(row, status) : row));
}

/** Drop one job from the desktop list after a confirmed delete. */
export function deskRowsWithoutJob<T extends { jobId: string }>(rows: readonly T[], jobId: string): T[] {
  const id = jobId.replace(/-/g, "");
  return rows.filter((row) => row.jobId.replace(/-/g, "") !== id);
}

export const deskDeleteLabel = "Delete";
export const deskDeleteConfirmLabel = "Confirm Delete";
export const deskDeleteCancelLabel = "Cancel";
export const deskDeleteBusyLabel = "Deleting…";
export const deskDeleteDoneLabel = "Job deleted.";

export function deskDeleteAsk(address: string, title: string): string {
  const place = address.trim() || title.trim();
  const name = title.trim();
  if (place && name && place !== name) return `Delete ${place} (${name})?`;
  return `Delete ${place || "this job"}?`;
}

export type DeskDeleteStep = "idle" | "confirm" | "deleting";

/** First click only opens the confirm step. Delete runs only from Confirm Delete. */
export function deskDeleteAfterClick(step: DeskDeleteStep): DeskDeleteStep {
  return step === "idle" ? "confirm" : step;
}

export function deskDeleteAfterCancel(): DeskDeleteStep {
  return "idle";
}

export function deskDeleteAfterConfirm(step: DeskDeleteStep): DeskDeleteStep {
  return step === "confirm" ? "deleting" : step;
}

/** Lazy-loaded Closed statuses. Combined stays on the default open list. */
export const deskClosedStatuses = ["Cancelled", "Bad Debt", "Refund"] as const;

export type DeskListFilter = "all" | MainStatus | "aftercare" | "combined";

export const deskListFilterOrder: readonly Exclude<DeskListFilter, "all">[] = ["new", "contacting", "quoting", "combined", "in_progress", "finished", "invoicing", "complete", "aftercare", "closed"];

export const deskListFilterLabels: Record<Exclude<DeskListFilter, "all">, string> = {
  ...deskMainLabels,
  aftercare: "Aftercare",
  combined: "Combined",
};

/** Aftercare and the Aftercare contact steps. */
export function deskIsAftercareStatus(status: string): boolean {
  const name = status.trim();
  return name === "Aftercare" || name.startsWith("Aftercare (");
}

/** All, or one list chip. Aftercare and Combined match the stored status. An unknown status stays in All. */
export function deskRowsForMain<T extends { main: string; status?: string }>(rows: readonly T[], main: string): T[] {
  if (!main || main === "all") return [...rows];
  if (main === "aftercare") return rows.filter((row) => deskIsAftercareStatus(row.status ?? ""));
  if (main === "combined") return rows.filter((row) => (row.status ?? "").trim() === "Combined");
  if (main === "complete") return rows.filter((row) => ((row.status ?? "").trim() ? (row.status ?? "").trim() === "Complete" : row.main === "complete"));
  if (main === "closed") {
    return rows.filter((row) => {
      const status = (row.status ?? "").trim();
      return status ? (deskClosedStatuses as readonly string[]).includes(status) : row.main === "closed";
    });
  }
  return rows.filter((row) => row.main === main);
}

/** New, then Quoting, then Contacting. This is the desk sort, not the filter chip order. */
export const deskStatusSortOrder: readonly MainStatus[] = ["new", "quoting", "contacting", "in_progress", "finished", "invoicing", "complete", "closed"];

export type DeskSort = "status" | "edited" | "scheduled";

export const deskSortStorageKey = "oro.desk.sort";

export function deskSortChoice(value: string | null): DeskSort {
  return value === "edited" || value === "scheduled" ? value : "status";
}

function keptOrder<T>(rows: readonly T[]): { row: T; index: number }[] {
  return rows.map((row, index) => ({ row, index }));
}

function dayKey(value: string | undefined): string {
  const day = (value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.replace(/-/g, "") : "";
}

/** Upcoming dates first, nearest first. Past dates after that, nearest first. A blank date is last. */
function scheduleRank(scheduled: string | undefined, today: string): number {
  const day = dayKey(scheduled);
  const start = dayKey(today);
  if (!day || !start) return Number.MAX_SAFE_INTEGER;
  const when = Number(day);
  const now = Number(start);
  if (when >= now) return when;
  return 50_000_000 + (now - when);
}

function editedRank(value: string | undefined): number {
  const parsed = Date.parse((value ?? "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Status groups use deskStatusSortOrder. Inside a group, the list order is kept. */
export function deskRowsSorted<T extends { main: string; editedAt?: string; scheduled?: string }>(
  rows: readonly T[],
  sort: DeskSort,
  today: string,
): T[] {
  const ranked = keptOrder(rows);
  if (sort === "edited") {
    ranked.sort((left, right) => editedRank(right.row.editedAt) - editedRank(left.row.editedAt) || left.index - right.index);
  } else if (sort === "scheduled") {
    ranked.sort((left, right) => scheduleRank(left.row.scheduled, today) - scheduleRank(right.row.scheduled, today) || left.index - right.index);
  } else {
    const order = new Map(deskStatusSortOrder.map((id, index) => [id, index]));
    ranked.sort((left, right) => (order.get(left.row.main as MainStatus) ?? 99) - (order.get(right.row.main as MainStatus) ?? 99) || left.index - right.index);
  }
  return ranked.map((item) => item.row);
}

function deskFilterPresent(rows: readonly { main: string; status?: string }[], id: Exclude<DeskListFilter, "all">): boolean {
  if (id === "aftercare") return rows.some((row) => deskIsAftercareStatus(row.status ?? ""));
  if (id === "combined") return rows.some((row) => (row.status ?? "").trim() === "Combined");
  if (id === "complete") return rows.some((row) => (row.status ?? "").trim() === "Complete" || (!(row.status ?? "").trim() && row.main === "complete"));
  if (id === "closed") return rows.some((row) => (deskClosedStatuses as readonly string[]).includes((row.status ?? "").trim()) || (!(row.status ?? "").trim() && row.main === "closed"));
  return rows.some((row) => row.main === id);
}

export function deskMainChoices(rows: readonly { main: string; status?: string }[]): { id: DeskListFilter; label: string }[] {
  return [
    { id: "all", label: "All" },
    ...deskListFilterOrder.filter((id) => deskFilterPresent(rows, id)).map((id) => ({ id, label: deskListFilterLabels[id] })),
  ];
}

/** Complete, Closed, Aftercare, and Combined stay on the filter bar even when that business has none of those jobs. */
export function deskListMainChoices(rows: readonly { main: string; status?: string }[]): { id: DeskListFilter; label: string }[] {
  return [
    { id: "all", label: "All" },
    ...deskListFilterOrder.filter((id) => id === "complete" || id === "closed" || id === "aftercare" || id === "combined" || deskFilterPresent(rows, id)).map((id) => ({ id, label: deskListFilterLabels[id] })),
  ];
}

export type DeskListScope = "active" | "complete" | "closed";

export function deskListScope(value: unknown): DeskListScope {
  return value === "complete" || value === "closed" ? value : "active";
}

/**
 * Complete is the Complete chip. Aftercare and Combined stay with open jobs.
 * Closed is Cancelled plus Bad Debt and Refund.
 */
export function deskJobScope(status: string): DeskListScope {
  const name = status.trim();
  if (name === "Complete") return "complete";
  if ((deskClosedStatuses as readonly string[]).includes(name)) return "closed";
  return "active";
}

export function deskJobInScope(status: string, scope: DeskListScope | "all"): boolean {
  return scope === "all" || deskJobScope(status) === scope;
}

export function deskJobsInScope<T extends DeskMainSource>(jobs: readonly T[], scope: DeskListScope | "all"): T[] {
  return jobs.filter((job) => job.operationalWorkflow?.needsAction ? scope==="all"||scope==="active" : deskJobInScope(job.status, scope));
}

/** Notion Status names for a desk list scope. Active excludes Complete and the Closed statuses. */
export function deskScopeStatusFilter(scope: DeskListScope, business: Business): { include?: string[]; exclude?: string[] } {
  const closed = deskClosedStatuses.filter((status) => business === "emporo" ? status !== "Refund" : true);
  if (scope === "complete") return { include: ["Complete"] };
  if (scope === "closed") return { include: [...closed] };
  return { exclude: ["Complete", ...closed] };
}

export function deskDocsForJobs<T extends { jobId: string }>(docs: readonly T[], jobs: readonly { jobId: string }[]): T[] {
  const ids = new Set(jobs.map((job) => job.jobId.replace(/-/g, "").toLowerCase()).filter(Boolean));
  return docs.filter((doc) => ids.has(doc.jobId.replace(/-/g, "").toLowerCase()));
}

export function mergeDeskRows(current: readonly DeskRow[], incoming: readonly DeskRow[]): DeskRow[] {
  const next = new Map(current.map((row) => [row.jobId.replace(/-/g, ""), row]));
  for (const row of incoming) next.set(row.jobId.replace(/-/g, ""), row);
  return [...next.values()];
}

/** All shows open jobs, including Aftercare and Combined. Other chips use deskRowsForMain. */
export function deskRowsForListMain<T extends { status: string; main: string }>(rows: readonly T[], main: string): T[] {
  if (!main || main === "all") return rows.filter((row) => deskJobScope(row.status) === "active");
  return deskRowsForMain(rows, main);
}

export type DeskDoc = {
  pageId: string;
  number: string;
  docId: string;
  pdfUrl: string;
  jobId: string;
  amountInc?: string;
  amountNote?: string;
  fenceQuote?: boolean;
  dueOn?: string;
  paidOn?: string;
  docStatus?: string;
  customer?: string;
  overdueLong?: boolean;
};

export type DeskJob = {
  operationalWorkflow?:import("@/lib/platform/workflow/display").OperationalDisplay;
  jobId: string;
  business: Business;
  address: string;
  title: string;
  status: string;
  tenantName?: string;
  tenantPhone?: string;
  tenantEmail?: string;
  tenantPhoneMuted?: boolean;
  tenantEmailMuted?: boolean;
  scheduled?: string;
  pmEmail?: string;
  vacant?: boolean;
  keyPickupOn?: string;
  keyEmailStatus?: string;
  keysReturned?: boolean;
  description?: string;
  departedOn?: string;
  completedOn?: string;
  editedAt?: string;
  introStatus?: string;
  introAt?: string;
  introBouncedAt?: string;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  departSkippedAt?: string;
  photoSkippedAt?: string;
  completionEmailed?: boolean;
  native?: boolean;
  notionPageId?: string;
  statusStepMode?: string;
  firstBookingAt?: string;
  keysCollectedAt?: string;
  keysReturnedAt?: string;
  contactParty?: string;
  stepLogs?: import("@/lib/jobs-app/step-log").StepLogEntry[];
};

export type DeskQuickChip = "today" | "week" | "to_invoice" | "overdue" | "key_pickup";

export type DeskRow = DeskJob & {
  test: boolean;
  main: MainStatus | "";
  quote: DeskDoc | null;
  invoices: DeskDoc[];
};

/** Address, work title, tenant, and quote or invoice number/customer. Empty query matches every row. */
export function deskRowMatchesSearch(
  row: Pick<DeskRow, "address" | "title" | "tenantName" | "quote" | "invoices">,
  query: string,
): boolean {
  const needle = query.trim();
  if (!needle) return true;
  return [row.address, row.title, row.tenantName, row.quote?.number, row.quote?.customer, ...row.invoices.map((invoice) => invoice.number), ...row.invoices.map((invoice) => invoice.customer)]
    .some((value) => listSearchMatches(value ?? "", needle));
}

/** A desktop row is marked TEST when the title or the address starts with TEST. */
export function isDeskTestJob(title: string, address: string): boolean {
  return title.trim().toLowerCase().startsWith("test") || address.trim().toLowerCase().startsWith("test");
}

/** Keeps the day-to-day jobs, then adds TEST jobs that were left out of that list. */
export function mergeDeskJobs(base: readonly DeskJob[], extra: readonly DeskJob[]): DeskJob[] {
  const seen = new Set(base.map((job) => job.jobId.replace(/-/g, "")));
  const added = extra.filter((job) => {
    const id = job.jobId.replace(/-/g, "");
    if (!id || seen.has(id) || !isDeskTestJob(job.title, job.address)) return false;
    seen.add(id);
    return true;
  });
  return [...base, ...added];
}

function sameId(left: string, right: string): boolean {
  return left.replace(/-/g, "") === right.replace(/-/g, "");
}

/** One row per job. The first quote wins. Invoices stay in the order they were given. */
export function joinDeskRows(
  jobs: readonly DeskJob[],
  quotes: readonly DeskDoc[],
  invoices: readonly DeskDoc[],
): DeskRow[] {
  return jobs.map((job) => {
    const quote = quotes.find((item) => sameId(item.jobId, job.jobId)) ?? null;
    return {
      ...job,
      test: isDeskTestJob(job.title, job.address),
      main: deskMainShown(job),
      quote,
      invoices: invoices.filter((invoice) => sameId(invoice.jobId, job.jobId)),
    };
  });
}

/** Melbourne calendar day, YYYY-MM-DD. */
export function deskMelbourneDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Monday of the Melbourne week that contains `today`. */
export function deskWeekStart(today: string): string {
  const [year, month, date] = today.split("-").map(Number);
  if (!year || !month || !date) return today;
  const noon = new Date(Date.UTC(year, month - 1, date, 2));
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Australia/Melbourne", weekday: "short" }).format(noon);
  const index = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[weekday] ?? 0;
  return new Date(Date.UTC(year, month - 1, date - index)).toISOString().slice(0, 10);
}

function dayOf(value: string): string {
  const day = value.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

function addDays(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, (date || 1) + count)).toISOString().slice(0, 10);
}

/** Collect Key or Key Appointing. Return Key is not a pickup. */
export function deskKeyPickup(row: { status: string; vacant?: boolean }): boolean {
  if (row.vacant === true) return true;
  return /collect key|key appointing/i.test(row.status);
}

/**
 * A placeholder tenant name or the unknown inbox. A blank name is not treated as pending,
 * and a vacant job is a key pickup instead.
 */
export function deskContactPending(row: { status: string; vacant?: boolean; tenantName?: string; tenantEmail?: string }): boolean {
  if (deskKeyPickup(row)) return false;
  const name = (row.tenantName ?? "").trim();
  const email = (row.tenantEmail ?? "").trim();
  if (!name && !email) return false;
  return placeholderKind(name, email) === "unknown";
}

function invoiceOverdue(invoice: DeskDoc, today: string): boolean {
  if (invoice.overdueLong === true) return true;
  const due = dayOf(invoice.dueOn ?? "");
  if (!due || due >= today) return false;
  if (dayOf(invoice.paidOn ?? "")) return false;
  const status = (invoice.docStatus ?? "").trim().toLowerCase();
  if (!status || status === "draft" || status.startsWith("draft")) return false;
  return true;
}

/** The Notion status Overdued, a past unpaid sent invoice, or the invoice Overdue 30+ flag. */
export function deskOverdue(row: { status: string; invoices: readonly DeskDoc[] }, today: string): boolean {
  if (/^overdued$/i.test(row.status.trim())) return true;
  return row.invoices.some((invoice) => invoiceOverdue(invoice, today));
}

export function deskScheduledDay(scheduled: string | undefined): string {
  return dayOf(scheduled ?? "");
}

export function deskOnDay(scheduled: string | undefined, today: string): boolean {
  const day = deskScheduledDay(scheduled);
  return Boolean(day) && day === today;
}

export function deskThisWeek(scheduled: string | undefined, today: string): boolean {
  const day = deskScheduledDay(scheduled);
  if (!day) return false;
  const start = deskWeekStart(today);
  return day >= start && day < addDays(start, 7);
}

export function deskMatchesQuick(row: DeskRow, chip: DeskQuickChip, today: string): boolean {
  if (chip === "today") return deskOnDay(row.scheduled, today);
  if (chip === "week") return deskThisWeek(row.scheduled, today);
  if (chip === "to_invoice") return row.main === "finished";
  if (chip === "overdue") return deskOverdue(row, today);
  return deskKeyPickup(row);
}

/** Every selected chip must match. An empty selection keeps the rows. */
export function deskRowsForQuick(rows: readonly DeskRow[], chips: readonly DeskQuickChip[], today: string): DeskRow[] {
  if (chips.length === 0) return [...rows];
  return rows.filter((row) => chips.every((chip) => deskMatchesQuick(row, chip, today)));
}

export function deskQuickCount(rows: readonly DeskRow[], chip: DeskQuickChip, today: string): number {
  return rows.filter((row) => deskMatchesQuick(row, chip, today)).length;
}

/** Invoice incl-GST when the page has it, otherwise the quote. Blank when neither figure came back. */
export function deskAmountInc(row: { quote: DeskDoc | null; invoices: readonly DeskDoc[] }): string {
  const invoice = row.invoices.map((item) => (item.amountInc ?? "").trim()).find(Boolean);
  if (invoice) return invoice;
  return (row.quote?.amountInc ?? "").trim();
}

/** Display title only. Stored Notion titles stay unchanged. */
export function readableJobHeading(address: string, description: string, title: string): string {
  const place = address.trim() || title.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const work = withoutScreenshotNote(description);
  if (place && work && !place.toLowerCase().includes(work.toLowerCase())) return `${place} · ${work}`;
  return place || title.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/** Work lines the panel heading does not already show. Stored descriptions stay unchanged. */
export function deskPanelWork(address: string, description: string, title: string): string {
  const place = address.trim() || title.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const heading = readableJobHeading(address, description, title);
  const lines = workListLines(description);
  const shown = heading !== place && heading !== title.replace(/_/g, " ").replace(/\s+/g, " ").trim()
    ? lines.filter((line) => {
      const text = line.replace(/^•\s+/, "").trim();
      return Boolean(text) && !heading.toLowerCase().includes(text.toLowerCase());
    })
    : lines;
  if (shown.length === 0) return "";
  if (shown.length === 1) return shown[0]!.replace(/^•\s+/, "");
  return shown.map((line) => (line.startsWith("• ") ? line : `• ${line}`)).join("\n");
}

const deskMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function deskShortDate(value: string): string {
  const day = value.trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return "";
  const month = deskMonths[Number(match[2]) - 1];
  if (!month) return "";
  return `${Number(match[3])} ${month} ${match[1]}`;
}

export function deskMoney(value: string): string {
  if (!value.trim()) return "";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(amount);
}

/** Quote or invoice customer, then the Customer title for the PM email, then the raw email. Display only. */
export function deskPm(
  row: { pmEmail?: string; quote: DeskDoc | null; invoices: readonly DeskDoc[] },
  titles: Readonly<Record<string, string>> = {},
): string {
  const named = (row.quote?.customer ?? "").trim() || row.invoices.map((item) => (item.customer ?? "").trim()).find(Boolean) || "";
  if (named) return named;
  const email = (row.pmEmail ?? "").trim();
  if (!email) return "—";
  return (titles[email.toLowerCase()] ?? "").trim() || email;
}

/** Row click, the Details button, and Esc or Close. */
export function deskPanelAfter(openId: string, event: "row" | "details" | "close" | "escape", jobId = ""): string {
  if (event === "close" || event === "escape") return "";
  return jobId || openId;
}

function textOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[]; url?: unknown };
  if (typeof row.url === "string") return row.url.trim();
  const parts = row.title ?? row.rich_text ?? [];
  return parts.map((part) => part.plain_text ?? "").join("").trim();
}

function relationOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const relation = (value as { relation?: { id?: string }[] }).relation;
  const id = relation?.[0]?.id;
  return typeof id === "string" ? id : "";
}

function selectOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: { name?: string } }).select;
  return typeof select?.name === "string" ? select.name.trim() : "";
}

function dateOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const formula = (value as { formula?: { date?: { start?: string } } }).formula;
  const fromFormula = formula?.date?.start;
  if (typeof fromFormula === "string" && fromFormula.trim()) return fromFormula.trim().slice(0, 10);
  const start = (value as { date?: { start?: string } }).date?.start;
  return typeof start === "string" ? start.trim().slice(0, 10) : "";
}

function flagOf(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if ((value as { checkbox?: unknown }).checkbox === true) return true;
  const formula = (value as { formula?: { boolean?: unknown; checkbox?: unknown; number?: unknown } }).formula;
  if (!formula) return false;
  if (formula.boolean === true || formula.checkbox === true) return true;
  return typeof formula.number === "number" && formula.number > 0;
}

function rollupOf(value: unknown): string {
  const direct = textOf(value);
  if (direct) return direct;
  if (!value || typeof value !== "object") return "";
  const array = (value as { rollup?: { array?: unknown[] } }).rollup?.array;
  if (!Array.isArray(array)) return "";
  for (const item of array) {
    const text = textOf(item);
    if (text) return text;
  }
  return "";
}

const invoiceDocKeys = ["Doc ID (Deposit Invoice)", "Doc ID (Stage 1)", "Doc ID (Stage 2)", "Doc ID (Final Invoice)", "Doc ID (General)"];
const invoiceUrlKeys = ["URL Deposit", "URL (Stage 1)", "URL (Stage 2)", "URL Final"];

/** Reads a quote page. Missing properties stay blank. Status is not used. */
export function deskQuoteFromPage(page: { id?: string; properties?: Record<string, unknown> }): DeskDoc | null {
  return deskDocFromPage(page, "Quote ID", "Google Doc ID", ["URL (Quote)"]);
}

/** Reads an invoice page. The Doc id is whichever type field is already filled. */
export function deskInvoiceFromPage(page: { id?: string; properties?: Record<string, unknown> }): DeskDoc | null {
  if (!page.id) return null;
  const properties = page.properties ?? {};
  const jobId = relationOf(properties.Job);
  if (!jobId) return null;
  const docId = invoiceDocKeys.map((key) => textOf(properties[key])).find(Boolean) ?? "";
  const pdfId = ["PDF ID (Deposit)", "PDF ID (Satge 1)", "PDF ID (Stage 2)", "PDF ID (Final)"].map((key) => textOf(properties[key])).find(Boolean) ?? "";
  const pdfUrl = invoiceUrlKeys.map((key) => textOf(properties[key])).find(Boolean) || (pdfId ? `https://drive.google.com/file/d/${pdfId}/view` : "");
  return {
    pageId: page.id,
    jobId,
    number: textOf(properties["Invoice ID"]),
    docId,
    pdfUrl,
    amountInc: invoiceAmountInc(properties),
    dueOn: dateOf(properties["Due Date"]),
    paidOn: dateOf(properties["Paid Date"]),
    docStatus: selectOf(properties.Status),
    customer: rollupOf(properties["Customer Name (rollup)"]),
    overdueLong: flagOf(properties["Overdue 30+"]),
  };
}

function deskDocFromPage(page: { id?: string; properties?: Record<string, unknown> }, numberKey: string, docKey: string, urlKeys: readonly string[]): DeskDoc | null {
  if (!page.id) return null;
  const properties = page.properties ?? {};
  const jobId = relationOf(properties.Job);
  if (!jobId) return null;
  return {
    pageId: page.id,
    jobId,
    number: textOf(properties[numberKey]),
    docId: textOf(properties[docKey]),
    pdfUrl: urlKeys.map((key) => textOf(properties[key])).find(Boolean) || (textOf(properties["PDF ID"]) ? `https://drive.google.com/file/d/${textOf(properties["PDF ID"])}/view` : ""),
    amountInc: quoteAmountInc(properties),
    customer: rollupOf(properties["Customer Name (rollup)"]),
    docStatus: selectOf(properties.Status),
  };
}
