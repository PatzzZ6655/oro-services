import type { Business } from "@/lib/jobs-app/types";
import { mainStatusLabels, mapStatus, type MainStatus } from "@/lib/job-status/map";

export const deskMainOrder: readonly MainStatus[] = ["new", "contacting", "quoting", "in_progress", "finished", "invoicing", "complete", "closed"];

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

export function deskMainOf(status: string): MainStatus | "" {
  return mapStatus(status)?.main ?? "";
}

/** All, or one Main status. An unknown status stays in All. */
export function deskRowsForMain<T extends { main: string }>(rows: readonly T[], main: string): T[] {
  if (!main || main === "all") return [...rows];
  return rows.filter((row) => row.main === main);
}

export function deskMainChoices(rows: readonly { main: string }[]): { id: "all" | MainStatus; label: string }[] {
  const present = new Set(rows.map((row) => row.main));
  return [
    { id: "all", label: "All" },
    ...deskMainOrder.filter((id) => present.has(id)).map((id) => ({ id, label: mainStatusLabels[id] })),
  ];
}

export type DeskDoc = {
  pageId: string;
  number: string;
  docId: string;
  pdfUrl: string;
  jobId: string;
};

export type DeskJob = {
  jobId: string;
  business: Business;
  address: string;
  title: string;
  status: string;
};

export type DeskRow = DeskJob & {
  test: boolean;
  main: MainStatus | "";
  quote: DeskDoc | null;
  invoices: DeskDoc[];
};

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
  return jobs.map((job) => ({
    ...job,
    test: isDeskTestJob(job.title, job.address),
    main: deskMainOf(job.status),
    quote: quotes.find((quote) => sameId(quote.jobId, job.jobId)) ?? null,
    invoices: invoices.filter((invoice) => sameId(invoice.jobId, job.jobId)),
  }));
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
  const pdfUrl = invoiceUrlKeys.map((key) => textOf(properties[key])).find(Boolean) ?? "";
  return { pageId: page.id, jobId, number: textOf(properties["Invoice ID"]), docId, pdfUrl };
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
    pdfUrl: urlKeys.map((key) => textOf(properties[key])).find(Boolean) ?? "",
  };
}
