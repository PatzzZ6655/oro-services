/**
 * Status labels Make writes when a tax invoice is sent.
 * Stage 1 and Stage 2 use Make's existing "Send" wording.
 * General has no separate sent option. Live general invoices use the final sent label.
 * Reminder Date is a formula of Issue Date plus 45 days, so the write sets Issue Date
 * and does not set reminder send.
 */
export function notionSentInvoiceStatus(type: string): string {
  if (type === "deposit") return "Sent (Deposit Tax Invoice)";
  if (type === "stage1") return "Send (Stage 1 Tax Invoice)";
  if (type === "stage2") return "Send (Stage 2 Tax Invoice)";
  return "Sent (Final Tax Invoice)";
}

export function notionSentInvoiceProperties(type: string, issueDate: string): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    Status: { select: { name: notionSentInvoiceStatus(type) } },
  };
  const day = issueDate.trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) properties["Issue Date"] = { date: { start: day } };
  return properties;
}

/** A job already set to Complete by a Final stays Complete. */
export function invoiceStatusWriteAllowed(current: string, next: string): boolean {
  return !(/^complete$/i.test(current.trim()) && !/^complete$/i.test(next.trim()));
}
