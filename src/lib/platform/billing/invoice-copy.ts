import { stripAmounts } from "@/lib/jobs-app/draft-copy";
import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import { invoiceDueDate as dueThirtyDays } from "@/lib/platform/invoices/tokens";
import type { BillingBusiness } from "@/lib/platform/billing/types";

/** Copies only. These template files are never edited. */
export const generalInvoiceTemplate = {
  emoro: "1LqJU2VfEnTKiqV46s577DKRezEKwuXxB1kvMrTRURiI",
  emporo: "19FrhDZqbyQVWGYfpfYwCQG7d9S41chupgIce3BXwU0U",
} as const;

/** Make's Draft folders. The copy is created here. The folders are not moved. */
export const draftInvoiceFolder = {
  emoro: "1kgX60OtCHr5butGGckJdRgCEREnUKvax",
  emporo: "1UiiKRytfOz31cMduyT-4IG5sNjBrxsTd",
} as const;

const moneyToken = /subtotal_ex_gst|gst_amount|total_inc_gst|labour_amount|materials_amount|callout_fee|variation_amount|callout_deduction|variation_desc/;

/** The sample sentences under Recommendation in both General templates. */
export const workPlaceholderSentences = [
  "The existing [item] is [worn / deteriorated / damaged] and will eventually require [repair / replacement].",
  "Alternatively, depending on its overall condition, [lower-cost option, e.g. coating / resealing / relining] may help prolong its remaining life.",
  "The [tenant / owner] is to monitor the area [during the next heavy downpour / in normal use] and advise if [any further water entry / the issue] occurs.",
  "[CCTV inspection / further investigation] is recommended to confirm [the condition / the source].",
] as const;

export type TextReplace = { replaceAllText: { containsText: { text: string; matchCase: boolean }; replaceText: string } };

function clip(value: string, max = 2000): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Drops dollar amounts. A visit count such as "2 visits" stays. */
export function withoutMoney(value: string): string {
  return stripAmounts(value)
    .replace(/\b\d[\d,]*(?:\.\d+)?\s*(?:ex|incl|plus)?\s*gst\b/gi, "")
    .replace(/\bgst\s*(?:of\s*)?\d[\d,]*(?:\.\d+)?\b/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+\n/g, "\n")
    .trim();
}

/** The ex-GST figure from an accepted quote. It is a suggestion, not a Doc value. */
export function quotedExGst(amount: string): string {
  const match = amount.replace(/,/g, "").match(/(\d+(?:\.\d{1,2})?)/);
  return match?.[1] ?? "";
}

export function amountSuggestion(amountEx: string): string {
  const amount = quotedExGst(amountEx);
  return amount ? `${amount} ex GST` : "";
}

export function melbourneIssueDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** General invoices are due 30 days after the issue date. */
export function generalDueDate(issueDate: string): string {
  return dueThirtyDays(issueDate, "current") ?? "";
}

export function generalInvoiceFileName(input: { number: string; address: string; issueDate: string; business: BillingBusiness }): string {
  const address = input.address.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  const brand = input.business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
  return `${input.number}_${address}_${input.issueDate}_${brand}`.slice(0, 240);
}

export function invoiceCarryBrief(input: {
  address: string;
  customer: string;
  tenants: readonly string[];
  description: string;
  dictation: string;
  leaveNotes: string;
  leaveIssues: string;
  outcome: string;
  photoNotes: string;
  quoteScope: string;
  quoteLines: readonly { label: string }[];
  amountEx: string;
}): { brief: string; amountEx: string } {
  const lines = input.quoteLines
    .map((line) => withoutMoney(line.label))
    .filter(Boolean);
  const amountEx = quotedExGst(input.amountEx);
  const parts = [
    input.address.trim() ? `Address: ${input.address.trim()}` : "",
    input.customer.trim() ? `Invoice to: ${input.customer.trim()}` : "",
    input.tenants.length > 0 ? `Tenants: ${input.tenants.map((name) => name.trim()).filter(Boolean).join(", ")}` : "",
    input.description.trim() ? `Job: ${withoutMoney(input.description)}` : "",
    input.outcome === "complete" ? "The job was marked complete on Leave." : "",
    input.leaveNotes.trim() ? `Leave notes: ${withoutMoney(input.leaveNotes)}` : "",
    input.leaveIssues.trim() ? `Leave issues: ${withoutMoney(input.leaveIssues)}` : "",
    input.photoNotes.trim() ? `Photo notes: ${withoutMoney(input.photoNotes)}` : "",
    input.quoteScope.trim() ? `Accepted quote: ${withoutMoney(input.quoteScope)}` : "",
    lines.length > 0 ? `Quoted work: ${lines.join("; ")}` : "",
    input.dictation.trim() ? `Pat's note: ${withoutMoney(input.dictation)}` : "",
  ].filter(Boolean);
  return { brief: parts.join("\n"), amountEx: amountEx ?? "" };
}

function replace(text: string, replaceText: string): TextReplace {
  return { replaceAllText: { containsText: { text, matchCase: true }, replaceText } };
}

/** Non-money tokens plus the Work Completed wording. Money tokens are not in the list. */
export function invoiceFillRequests(input: {
  customerName: string;
  address: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  primaryObjective: string;
  tasks: readonly InvoiceTask[];
  recommendation: string;
  notesMode: string;
  notesText: string;
}): TextReplace[] {
  const objective = clip(withoutMoney(input.primaryObjective));
  const tasks = input.tasks
    .map((task) => [clip(withoutMoney(task.label), 120), clip(withoutMoney(task.text))].filter(Boolean).join(": "))
    .filter(Boolean)
    .join("\n");
  const notes = input.notesMode === "remove" ? "" : clip(withoutMoney(input.notesText));
  const recommendation = [clip(withoutMoney(input.recommendation)), notes].filter(Boolean).join("\n");
  const requests: TextReplace[] = [];
  const token = (name: string, value: string) => {
    const next = clip(value, 300);
    if (next) requests.push(replace(name, next));
  };
  token("customer_name", input.customerName);
  token("property_address", input.address);
  token("invoice_number", input.invoiceNumber);
  token("invoice_date", input.issueDate);
  token("due_date", input.dueDate);
  if (objective) requests.push(replace("Primary Objective", `Primary Objective\n${objective}`));
  if (tasks) requests.push(replace("Tasks Completed", `Tasks Completed\n${tasks}`));
  workPlaceholderSentences.forEach((sentence, index) => {
    requests.push(replace(sentence, index === 0 ? recommendation : ""));
  });
  return requests;
}

export function fillWritesMoney(requests: readonly TextReplace[]): boolean {
  return requests.some((request) => moneyToken.test(request.replaceAllText.containsText.text) || /\$\s?\d/.test(request.replaceAllText.replaceText));
}
