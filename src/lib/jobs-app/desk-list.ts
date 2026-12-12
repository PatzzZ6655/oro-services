import type { Business } from "@/lib/jobs-app/types";

export type DeskDoc = {
  pageId: string;
  number: string;
  docId: string;
  pdfUrl: string;
  jobId: string;
};

export type DeskRow = {
  jobId: string;
  business: Business;
  address: string;
  title: string;
  status: string;
  quote: DeskDoc | null;
  invoices: DeskDoc[];
};

function sameId(left: string, right: string): boolean {
  return left.replace(/-/g, "") === right.replace(/-/g, "");
}

/** One row per job. The first quote wins. Invoices stay in the order they were given. */
export function joinDeskRows(
  jobs: readonly { jobId: string; business: Business; address: string; title: string; status: string }[],
  quotes: readonly DeskDoc[],
  invoices: readonly DeskDoc[],
): DeskRow[] {
  return jobs.map((job) => ({
    jobId: job.jobId,
    business: job.business,
    address: job.address,
    title: job.title,
    status: job.status,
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
