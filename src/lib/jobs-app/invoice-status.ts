import type { Business } from "@/lib/jobs-app/types";
import { invoicePaidJobStatus, notionPaidStatus } from "@/lib/platform/billing/invoice-paid";
import { invoiceTypeFromNotion, notionInvoicingJobStatus } from "@/lib/platform/invoices/notion-draft";
import { notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";

/** Notion Tax Invoice Status options. Emoro has Refund. Emporo has Combined. */
export const emoroInvoiceStatuses = [
  "Draft",
  "Draft Send",
  "Ready to send (Deposit)_Webhook",
  "Ready ro send (Stage 1)",
  "Ready to send (Stage 2)",
  "Ready to send (Final)",
  "Sent (Deposit Tax Invoice)",
  "Send (Stage 1 Tax Invoice)",
  "Send (Stage 2 Tax Invoice)",
  "Sent (Final Tax Invoice)",
  "Paid (Deposit)_Webhook",
  "Paid (Stage 1)",
  "Paid (Stage 2)",
  "Paid (Final)",
  "Overdue",
  "Refund",
  "Bad Debt",
] as const;

export const emporoInvoiceStatuses = [
  "Draft",
  "Draft Send",
  "Ready to send (Deposit)_Webhook",
  "Ready ro send (Stage 1)",
  "Ready to send (Stage 2)",
  "Ready to send (Final)",
  "Sent (Deposit Tax Invoice)",
  "Send (Stage 1 Tax Invoice)",
  "Send (Stage 2 Tax Invoice)",
  "Sent (Final Tax Invoice)",
  "Paid (Deposit)_Webhook",
  "Paid (Stage 1)",
  "Paid (Stage 2)",
  "Paid (Final)",
  "Overdue",
  "Combined",
  "Bad Debt",
] as const;

const sharedStatuses = ["Draft", "Draft Send", "Overdue", "Bad Debt"] as const;

function invoiceKind(type: string): string {
  const trimmed = type.trim();
  if (trimmed === "deposit" || trimmed === "stage1" || trimmed === "stage2" || trimmed === "final" || trimmed === "general") return trimmed || "general";
  return invoiceTypeFromNotion(trimmed);
}

function readyStatus(type: string): string {
  if (type === "deposit") return "Ready to send (Deposit)_Webhook";
  if (type === "stage1") return "Ready ro send (Stage 1)";
  if (type === "stage2") return "Ready to send (Stage 2)";
  return "Ready to send (Final)";
}

/** Status choices for one invoice. Paid, sent, and ready options stay on that invoice's type. */
export function invoiceStatusChoices(business: Business, invoiceType: string, current = ""): string[] {
  const type = invoiceKind(invoiceType);
  const choices = [
    ...sharedStatuses,
    business === "emporo" ? "Combined" : "Refund",
    readyStatus(type),
    notionSentInvoiceStatus(type),
    notionPaidStatus(type),
  ];
  const stored = current.trim();
  if (stored && !choices.includes(stored)) choices.unshift(stored);
  return choices;
}

export function invoiceStatusAllowed(business: Business, invoiceType: string, status: string, current = ""): boolean {
  return invoiceStatusChoices(business, invoiceType, current).includes(status.trim());
}

export function invoiceStatusIsPaid(status: string): boolean {
  return /^Paid(?:\s|\(|$)/i.test(status.trim());
}

/**
 * Job status already used when this invoice status is written.
 * Paid uses the Mark paid mapping. Sent and ready-to-send use the invoicing mapping.
 * Overdue uses the reminder mapping. Other statuses leave the job unchanged.
 */
export function invoiceStatusJobStatus(invoiceType: string, status: string, completeJob = false): string | null {
  const type = invoiceKind(invoiceType);
  const value = status.trim();
  if (invoiceStatusIsPaid(value)) return invoicePaidJobStatus(type, completeJob);
  if (value === "Overdue") return "Overdued";
  if (value === notionSentInvoiceStatus(type) || value === readyStatus(type)) return notionInvoicingJobStatus(type);
  return null;
}
