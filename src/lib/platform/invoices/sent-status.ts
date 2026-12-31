import { invoiceDocProperty } from "@/lib/platform/real-switch";
import { invoicePdfFields } from "@/lib/platform/invoices/notion-draft";

/**
 * Status labels Make writes when a tax invoice is sent.
 * Stage 1 and Stage 2 use Make's existing "Send" wording.
 * General has no separate sent option. Live general invoices use the final sent label.
 * Reminder Date is a formula of Issue Date plus 45 days, so the write sets Issue Date
 * and does not set reminder send.
 */
/** A Notion invoice the desk can mark paid. Sent or Paid counts as sent. */
export function notionInvoiceDeskState(status: string, paidDate: string): { sent: boolean; paidAt: string } {
  const paid = Boolean(paidDate.trim()) || /^Paid \(/i.test(status);
  return { sent: paid || /^(?:Sent|Send) \(/i.test(status.trim()) || /^(?:Sent|Overdue)$/i.test(status.trim()), paidAt: paid ? paidDate.trim() || "paid" : "" };
}

export function notionSentInvoiceStatus(type: string): string {
  if (type === "deposit") return "Sent (Deposit Tax Invoice)";
  if (type === "stage1") return "Send (Stage 1 Tax Invoice)";
  if (type === "stage2") return "Send (Stage 2 Tax Invoice)";
  return "Sent (Final Tax Invoice)";
}

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  return { rich_text: [{ type: "text", text: { content: content.slice(0, 2000) } }] };
}

/** Issue date, Doc ID, and PDF link. Status is left as it is. */
export function notionInvoiceFileProperties(type: string, issueDate: string, files?: { pdfUrl?: string; pdfId?: string; docId?: string }): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const day = issueDate.trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) properties["Issue Date"] = { date: { start: day } };
  const docId = files?.docId?.trim() ?? "";
  const pdfId = files?.pdfId?.trim() ?? "";
  const pdfUrl = files?.pdfUrl?.trim() ?? "";
  if (docId) properties[invoiceDocProperty(type)] = rich(docId);
  const pdf = invoicePdfFields(type);
  if (pdfId) properties[pdf.id] = rich(pdfId);
  if (pdfUrl) properties[pdf.url] = { url: pdfUrl };
  return properties;
}

export function notionSentInvoiceProperties(type: string, issueDate: string, files?: { pdfUrl?: string; pdfId?: string; docId?: string }): Record<string, unknown> {
  return {
    Status: { select: { name: notionSentInvoiceStatus(type) } },
    ...notionInvoiceFileProperties(type, issueDate, files),
  };
}

/** A job already set to Complete by a Final stays Complete. */
export function invoiceStatusWriteAllowed(current: string, next: string): boolean {
  return !(/^complete$/i.test(current.trim()) && !/^complete$/i.test(next.trim()));
}
