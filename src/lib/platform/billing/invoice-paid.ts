import { mapStatus } from "@/lib/job-status/map";
import { draftInvoiceFolder, invoiceTemplates, melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { receivedInvoiceFolder, recentInvoiceFolder } from "@/lib/platform/drive/quote-pdf";
import type { BillingBusiness } from "@/lib/platform/billing/types";

/** Make has no General paid flow. Only a General invoice offers the Complete tick, and it stays off until Pat ticks it. */
export function invoiceCompleteTick(type: string): boolean {
  return type === "general" || type === "";
}

/** The platform status written when this invoice is paid. Null means the job status is left as it is. */
export function invoicePaidJobStatus(type: string, completeJob: boolean): string | null {
  const label = type === "deposit"
    ? "Invoicing (deposit)_received"
    : type === "stage1"
      ? "Invoicing (Stage 1)_received"
      : type === "stage2"
        ? "Invoicing (Stage 2)_received"
        : type === "final"
          ? "Complete"
          : invoiceCompleteTick(type) && completeJob
            ? "Complete"
            : "";
  return label && mapStatus(label) ? label : null;
}

/** A historical receipt must have an explicitly chosen, real Melbourne calendar date. */
export function confirmedInvoicePaidDate(value: string, now = new Date()): string | null {
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text > melbourneIssueDate(now)) return null;
  const parsed = new Date(text + "T00:00:00Z");
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

export function paidDateOrToday(value: string, now = new Date()): string {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return melbourneIssueDate(now);
}

/** Notion status written when this invoice is marked paid. General uses the final option. */
export function notionPaidStatus(type: string): string {
  if (type === "deposit") return "Paid (Deposit)_Webhook";
  if (type === "stage1") return "Paid (Stage 1)";
  if (type === "stage2") return "Paid (Stage 2)";
  return "Paid (Final)";
}

/** Shown on the invoice row after Mark paid. */
export function paidPdfResult(already: boolean): string {
  return already ? "PDF already moved." : "PDF moved to Received.";
}

/** Drive link for the current PDF ID. A blank id stays blank. */
export function currentInvoicePdfUrl(pdfId: string): string {
  const id = pdfId.trim();
  return id ? `https://drive.google.com/file/d/${id}/view` : "";
}

/** Paid 7 Dec 2026. */
export function invoicePaidPhrase(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return "Paid";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `Paid ${pick("day")} ${pick("month")} ${pick("year")}`.replace(/\s+/g, " ").trim();
}

export function forbiddenInvoiceParents(): string[] {
  const templates = Object.values(invoiceTemplates).flatMap((row) => Object.values(row));
  return [...templates, draftInvoiceFolder.emoro, draftInvoiceFolder.emporo];
}

/** Parents change only between this company's Recently and Received folders. */
export function pdfParentMove(input: {
  parents: readonly string[];
  from: string;
  to: string;
  forbidden?: readonly string[];
}): { add: string; remove: string } | { already: true } | { blocked: string } {
  const forbidden = input.forbidden ?? forbiddenInvoiceParents();
  if (!input.from || !input.to || input.from === input.to) return { blocked: "Nothing was moved." };
  if (forbidden.includes(input.from) || forbidden.includes(input.to)) return { blocked: "Nothing was moved." };
  if (input.parents.some((id) => forbidden.includes(id))) return { blocked: "That file is not this invoice PDF. Nothing was moved." };
  if (input.parents.includes(input.to)) return { already: true };
  if (!input.parents.includes(input.from)) return { blocked: "That PDF is not in the expected folder. Nothing was moved." };
  return { add: input.to, remove: input.from };
}

export function paidFolderPair(business: BillingBusiness, direction: "receive" | "undo"): { from: string; to: string } {
  const recent = recentInvoiceFolder[business];
  const received = receivedInvoiceFolder[business];
  return direction === "receive" ? { from: recent, to: received } : { from: received, to: recent };
}
