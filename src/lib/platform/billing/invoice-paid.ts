import { draftInvoiceFolder, invoiceTemplates, melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { receivedInvoiceFolder, recentInvoiceFolder } from "@/lib/platform/drive/quote-pdf";
import type { BillingBusiness } from "@/lib/platform/billing/types";

/** General and Final may finish the platform job. Deposit and Stage never do. A blank type is an older General invoice. */
export function invoiceCanComplete(type: string): boolean {
  return type === "general" || type === "final" || type === "";
}

export function paidDateOrToday(value: string, now = new Date()): string {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return melbourneIssueDate(now);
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
