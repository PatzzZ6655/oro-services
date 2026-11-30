import { taxInvoiceTokens, tokenValue, type InvoiceKind, type InvoiceSource } from "@/lib/platform/invoices/tokens";

export type StoredInvoice = {
  id: string;
  business: "emoro" | "emporo";
  kind: InvoiceKind;
  invoiceNumber: string;
  issueDate: string;
  amountExGst: string;
  customerName: string;
  address: string;
};

export type InvoiceCompare = {
  id: string;
  match: boolean;
  mismatches: string[];
};

function same(left: string, right: string): boolean {
  return left.trim() === right.trim();
}

function day(value: string): string {
  return value.trim().slice(0, 10);
}

/** Compare the tokens Make would write with the invoice fields already stored. */
export function compareTaxInvoice(source: InvoiceSource, stored: StoredInvoice): InvoiceCompare {
  const tokens = taxInvoiceTokens(source);
  const mismatches: string[] = [];
  const number = tokenValue(tokens, "invoice_number") || tokenValue(tokens, "invoice_no");
  if (!same(number, stored.invoiceNumber)) mismatches.push("invoice number");
  const issued = tokenValue(tokens, "invoice_date");
  if (day(issued) !== day(stored.issueDate)) mismatches.push("issue date");
  const ex = tokenValue(tokens, "subtotal_ex_gst") || tokenValue(tokens, "project_total_ex_gst") || tokenValue(tokens, "project_total_excl");
  if (ex && !same(ex, stored.amountExGst)) mismatches.push("amount ex GST");
  if (stored.customerName && !same(tokenValue(tokens, "customer_name") || tokenValue(tokens, "client_name"), stored.customerName)) mismatches.push("customer");
  if (stored.address && !same(tokenValue(tokens, "property_address"), stored.address)) mismatches.push("address");
  return { id: stored.id, match: mismatches.length === 0, mismatches };
}
