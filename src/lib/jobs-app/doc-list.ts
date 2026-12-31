import type { Business } from "@/lib/jobs-app/types";
import { listSearchMatches } from "@/lib/jobs-app/list-search";
import { invoiceAmountInc, quoteAmountInc } from "@/lib/jobs-app/notion-money";
import { notionInvoiceDeskState, notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";
import { invoiceTypeFromNotion, notionInvoicingJobStatus } from "@/lib/platform/invoices/notion-draft";

export type DocListKind = "quote" | "invoice";
export type DocListBusiness = Business | "all";

export type DocListRow = {
  id: string;
  kind: DocListKind;
  business: Business;
  jobId: string;
  number: string;
  address: string;
  title: string;
  status: string;
  chip: string;
  amountInc: string;
  amountEx?: string;
  amountNote?: string;
  fenceQuote?: boolean;
  dueOn: string;
  createdAt: string;
  docId: string;
  pdfUrl: string;
  notionUrl: string;
  invoiceType: string;
  sent: boolean;
  paidAt: string;
};

export type BillingDocListRow = {
  id: string;
  kind: DocListKind;
  business: Business;
  jobId: string;
  number: string;
  address: string;
  amountInc: string;
  dueOn: string;
  createdAt: string;
  docId: string;
  pdfUrl: string;
  invoiceType: string;
  sent: boolean;
  paidAt: string;
  status: string;
};

const quoteSources: Record<Business, string> = {
  emoro: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee",
  emporo: "ee091037-f9ca-8218-b523-87b16fdf4085",
};

const invoiceSources: Record<Business, string> = {
  emoro: "51b12b54-f7c5-4609-9448-536d94d98780",
  emporo: "d4e91037-f9ca-82ce-891a-87e75d0b6490",
};

export function docListSource(business: Business, kind: DocListKind): string {
  return kind === "quote" ? quoteSources[business] : invoiceSources[business];
}

/** Case-insensitive number key. Underscores drop out, and leading zeros on each digit run are ignored. */
export function docNumberSearchKey(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, "").replace(/\d+/g, (digits) => digits.replace(/^0+/, "") || "0");
}

export function docAmountSearchKey(value: string): string {
  return value.replace(/[^0-9.]/g, "");
}

export function docListMatchesSearch(row: Pick<DocListRow, "number" | "address" | "amountInc">, query: string): boolean {
  const needle = query.trim();
  if (!needle) return true;
  const numberKey = docNumberSearchKey(row.number);
  const queryKey = docNumberSearchKey(needle);
  if (queryKey && numberKey.includes(queryKey)) return true;
  if (listSearchMatches(row.address, needle)) return true;
  const amountKey = docAmountSearchKey(row.amountInc);
  const queryAmount = docAmountSearchKey(needle);
  return Boolean(queryAmount) && amountKey.includes(queryAmount);
}

export function quoteStatusChip(status: string): string {
  const value = status.trim();
  if (!value || /^draft$/i.test(value) || value === "Quote Created") return "Draft";
  if (/reject/i.test(value)) return "Rejected";
  if (/pending/i.test(value) && /approv/i.test(value)) return "Pending approval";
  if (/approv|accepted/i.test(value)) return "Accepted";
  if (/variation|aftercare/i.test(value)) return "Variation";
  if (/sent|pending|ready to send/i.test(value)) return "Sent";
  return value;
}

export function invoiceStatusChip(status: string, paidAt: string, sent: boolean): string {
  if (paidAt.trim() || /^Paid/i.test(status)) return "Paid";
  if (/overdue/i.test(status)) return "Overdue";
  if (sent || /^(?:Sent|Send) \(/i.test(status)) return "Sent";
  return "Draft";
}

export function docListChips(rows: readonly { chip: string }[]): { id: string; label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.chip, (counts.get(row.chip) ?? 0) + 1);
  return [
    { id: "all", label: "All", count: rows.length },
    ...[...counts.entries()].sort((left, right) => left[0].localeCompare(right[0])).map(([id, count]) => ({ id, label: id, count })),
  ];
}

export function docRowsNewestFirst<T extends { createdAt: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => right.createdAt.localeCompare(left.createdAt) || 0);
}

export function notionPageUrl(pageId: string): string {
  const id = pageId.replace(/-/g, "").trim();
  return id ? `https://www.notion.so/${id}` : "";
}

export function drivePdfUrl(fileId: string, fallback = ""): string {
  const id = fileId.trim();
  if (id) return `https://drive.google.com/file/d/${id}/view`;
  return fallback.trim();
}

/** List rows store the document number as title. PDF refresh still needs a TEST title or address when the job is a TEST job. */
export function docListRefreshJob(row: Pick<DocListRow, "kind" | "title" | "address" | "number">): { title: string; address: string } {
  const title = row.title.trim();
  const address = row.address.trim();
  const number = row.number.trim();
  if (row.kind === "invoice") {
    if (/^test/i.test(title) || /^test/i.test(address)) return { title: title || address, address };
    if (/^TEST/i.test(number)) return { title: `TEST ${number}`, address };
    return { title: title || address, address };
  }
  if (/^TEST\b/i.test(title) || /^TEST\b/i.test(address)) return { title: title || address, address };
  if (/^TEST/i.test(title) || /^TEST/i.test(address) || /^TEST/i.test(number)) return { title: `TEST ${number || title || address}`, address };
  return { title: title || address, address };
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
  const id = (value as { relation?: { id?: string }[] }).relation?.[0]?.id;
  return typeof id === "string" ? id : "";
}

function selectOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: string } }).select?.name;
  return typeof name === "string" ? name.trim() : "";
}

function dateOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const formula = (value as { formula?: { date?: { start?: string } } }).formula?.date?.start;
  if (typeof formula === "string" && formula.trim()) return formula.trim().slice(0, 10);
  const start = (value as { date?: { start?: string } }).date?.start;
  return typeof start === "string" ? start.trim().slice(0, 10) : "";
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

function createdOf(page: { created_time?: unknown }): string {
  return typeof page.created_time === "string" ? page.created_time : "";
}

const invoiceDocKeys = ["Doc ID (Deposit Invoice)", "Doc ID (Stage 1)", "Doc ID (Stage 2)", "Doc ID (Final Invoice)", "Doc ID (General)"];
const invoiceUrlKeys = ["URL Deposit", "URL (Stage 1)", "URL (Stage 2)", "URL Final"];
const invoicePdfKeys = ["PDF ID (Deposit)", "PDF ID (Satge 1)", "PDF ID (Stage 2)", "PDF ID (Final)"];

export function quoteRowFromNotion(page: { id?: string; created_time?: unknown; properties?: Record<string, unknown> }, business: Business): DocListRow | null {
  if (!page.id) return null;
  const properties = page.properties ?? {};
  const jobId = relationOf(properties.Job);
  if (!jobId) return null;
  const status = selectOf(properties.Status);
  const pdfId = textOf(properties["PDF ID"]);
  return {
    id: page.id,
    kind: "quote",
    business,
    jobId,
    number: textOf(properties["Quote ID"]),
    address: rollupOf(properties["Property (rollup)"]) || rollupOf(properties["Property (from Job)"]),
    title: textOf(properties["Quote ID"]),
    status,
    chip: quoteStatusChip(status),
    amountInc: quoteAmountInc(properties),
    dueOn: dateOf(properties["Due Date"]),
    createdAt: createdOf(page),
    docId: textOf(properties["Google Doc ID"]),
    pdfUrl: drivePdfUrl(pdfId, textOf(properties["URL (Quote)"])),
    notionUrl: notionPageUrl(page.id),
    invoiceType: "",
    sent: quoteStatusChip(status) !== "Draft",
    paidAt: "",
  };
}

export function invoiceRowFromNotion(page: { id?: string; created_time?: unknown; properties?: Record<string, unknown> }, business: Business): DocListRow | null {
  if (!page.id) return null;
  const properties = page.properties ?? {};
  const jobId = relationOf(properties.Job);
  if (!jobId) return null;
  const status = selectOf(properties.Status);
  const paidOn = dateOf(properties["Paid Date"]);
  const desk = notionInvoiceDeskState(status, paidOn);
  const pdfId = invoicePdfKeys.map((key) => textOf(properties[key])).find(Boolean) ?? "";
  const invoiceType = invoiceTypeFromNotion(selectOf(properties["Invoice Type"]));
  return {
    id: page.id,
    kind: "invoice",
    business,
    jobId,
    number: textOf(properties["Invoice ID"]),
    address: rollupOf(properties["Address (rollup)"]) || rollupOf(properties["Address (from Job)"]),
    title: textOf(properties["Invoice ID"]),
    status,
    chip: invoiceStatusChip(status, desk.paidAt, desk.sent),
    amountInc: invoiceAmountInc(properties, invoiceType),
    dueOn: dateOf(properties["Due Date"]),
    createdAt: createdOf(page),
    docId: invoiceDocKeys.map((key) => textOf(properties[key])).find(Boolean) ?? "",
    pdfUrl: drivePdfUrl(pdfId, invoiceUrlKeys.map((key) => textOf(properties[key])).find(Boolean) ?? ""),
    notionUrl: notionPageUrl(page.id),
    invoiceType,
    sent: desk.sent,
    paidAt: desk.paidAt,
  };
}

function sameNumber(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function fillBlank(current: string, next: string): string {
  return current.trim() || next.trim();
}

/** Notion rows stay the list. Platform amounts, due dates, and sent state fill blanks. Legacy blank amounts stay blank. */
export function mergeDocListRows(notion: readonly DocListRow[], billing: readonly BillingDocListRow[]): DocListRow[] {
  const used = new Set<string>();
  const merged = notion.map((row) => {
    const match = billing.find((item) => item.kind === row.kind && item.business === row.business && sameNumber(item.number, row.number));
    if (!match) return row;
    used.add(match.id);
    const amountInc = fillBlank(row.amountInc, match.amountInc);
    const paidAt = fillBlank(row.paidAt, match.paidAt);
    const sent = row.sent || match.sent;
    const status = row.status || match.status;
    return {
      ...row,
      address: fillBlank(row.address, match.address),
      amountInc,
      dueOn: fillBlank(row.dueOn, match.dueOn),
      docId: fillBlank(row.docId, match.docId),
      pdfUrl: fillBlank(row.pdfUrl, match.pdfUrl),
      invoiceType: fillBlank(row.invoiceType, match.invoiceType),
      sent,
      paidAt,
      status,
      chip: row.kind === "quote" ? quoteStatusChip(status) : invoiceStatusChip(status, paidAt, sent),
    };
  });
  for (const item of billing) {
    if (used.has(item.id) || !item.number.trim()) continue;
    merged.push({
      id: item.id,
      kind: item.kind,
      business: item.business,
      jobId: item.jobId,
      number: item.number,
      address: item.address,
      title: item.number,
      status: item.status,
      chip: item.kind === "quote" ? quoteStatusChip(item.status) : invoiceStatusChip(item.status, item.paidAt, item.sent),
      amountInc: item.amountInc,
      dueOn: item.dueOn,
      createdAt: item.createdAt,
      docId: item.docId,
      pdfUrl: item.pdfUrl,
      notionUrl: "",
      invoiceType: item.invoiceType,
      sent: item.sent,
      paidAt: item.paidAt,
    });
  }
  return docRowsNewestFirst(merged);
}

export function invoiceOutsideSendDetail(number: string): { number: string; emailed: false; outside: true } {
  return { number: number.trim(), emailed: false, outside: true };
}

export function invoiceOutsideSendPlan(input: { status: string; paidAt: string; sent: boolean; invoiceType: string }): {
  ok: boolean;
  message: string;
  notionStatus: string;
  jobStatus: string;
  emailed: false;
} {
  if (input.paidAt.trim() || /^Paid/i.test(input.status)) {
    return { ok: false, message: "This invoice is already paid. Nothing was marked sent.", notionStatus: "", jobStatus: "", emailed: false };
  }
  if (input.sent || /^(?:Sent|Send) \(/i.test(input.status.trim()) || /^(?:Sent|Overdue)$/i.test(input.status.trim())) {
    return { ok: false, message: "This invoice is already sent. Nothing was marked again.", notionStatus: "", jobStatus: "", emailed: false };
  }
  if (!["Draft", "Draft Send", "Ready to send (Deposit)_Webhook", "Ready ro send (Stage 1)", "Ready to send (Stage 2)", "Ready to send (Final)"].includes(input.status.trim())) {
    return { ok: false, message: "This invoice status requires review. Nothing was marked sent.", notionStatus: "", jobStatus: "", emailed: false };
  }
  const type = input.invoiceType.trim() || "general";
  return {
    ok: true,
    message: "",
    notionStatus: notionSentInvoiceStatus(type),
    jobStatus: notionInvoicingJobStatus(type),
    emailed: false,
  };
}

/** Keep actions aligned with the document's recorded state, not a guessed sent flag. */
export function invoiceListActions(row: Pick<DocListRow, "jobId" | "number" | "status" | "invoiceType" | "sent" | "paidAt" | "pdfUrl">, duplicate = false) {
  const identified = Boolean(row.jobId.trim() && row.number.trim() && row.number.trim().toLowerCase() !== "invoice" && !duplicate);
  const hasPdf = identified && Boolean(row.pdfUrl.trim());
  const paid = Boolean(row.paidAt.trim() || /^Paid(?:\s|\(|$)/i.test(row.status.trim()));
  const sent = row.sent || /^(?:Sent|Send) \(/i.test(row.status.trim()) || /^(?:Sent|Overdue)$/i.test(row.status.trim());
  const closed = /^(?:Bad Debt|Refund|Combined|Void(?:ed)?|Superseded|Credited)$/i.test(row.status.trim());
  return {
    identified,
    markOutside: hasPdf && !paid && !closed && invoiceOutsideSendPlan(row).ok,
    markPaid: hasPdf && sent && !paid && !closed,
    prepareEmail: hasPdf && !closed && (paid || sent || invoiceOutsideSendPlan(row).ok),
    undoPaid: hasPdf && paid && Boolean(row.paidAt.trim()),
  };
}
