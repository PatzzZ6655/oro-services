import { invoiceDocProperty } from "@/lib/platform/real-switch";

/** Make's invoice button leaves Status as Draft. Ready to send is a later, separate step. */
export const notionDraftStatus = "Draft";

export function notionInvoiceTypeName(type: string): string {
  if (type === "deposit") return "Deposit";
  if (type === "stage1") return "Stage 1";
  if (type === "stage2") return "Stage 2";
  if (type === "final") return "Final";
  return "";
}

export function invoiceTypeFromNotion(name: string): string {
  if (name === "Deposit") return "deposit";
  if (name === "Stage 1") return "stage1";
  if (name === "Stage 2") return "stage2";
  if (name === "Final") return "final";
  return "general";
}

/** Job status Make's ready-to-send scenario writes. General uses the final label. */
export function notionInvoicingJobStatus(type: string): string {
  if (type === "deposit") return "Invoicing (deposit)";
  if (type === "stage1") return "Invoicing (Stage 1)";
  if (type === "stage2") return "Invoicing (Stage 2)";
  return "Invoicing (final)";
}

/** PDF fields Make writes on ready-to-send. Stage 1 keeps Notion's existing "Satge" spelling. */
export function invoicePdfFields(type: string): { url: string; id: string } {
  if (type === "deposit") return { url: "URL Deposit", id: "PDF ID (Deposit)" };
  if (type === "stage1") return { url: "URL (Stage 1)", id: "PDF ID (Satge 1)" };
  if (type === "stage2") return { url: "URL (Stage 2)", id: "PDF ID (Stage 2)" };
  return { url: "URL Final", id: "PDF ID (Final)" };
}

export function notionAmount(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

export function notionDraftProperties(input: {
  number: string;
  jobId: string;
  type: string;
  docId?: string;
  amountEx?: string;
  customerId?: string;
  propertyId?: string;
}): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    "Invoice ID": { title: [{ type: "text", text: { content: input.number.slice(0, 200) } }] },
    Status: { select: { name: notionDraftStatus } },
  };
  if (input.jobId.trim()) properties.Job = { relation: [{ id: input.jobId }] };
  if (input.customerId?.trim()) properties["Customer (PM)"] = { relation: [{ id: input.customerId.trim() }] };
  if (input.propertyId?.trim()) properties.Address = { relation: [{ id: input.propertyId.trim() }] };
  const typeName = notionInvoiceTypeName(input.type);
  if (typeName) properties["Invoice Type"] = { select: { name: typeName } };
  const docId = input.docId?.trim() ?? "";
  if (docId) properties[invoiceDocProperty(input.type)] = { rich_text: [{ type: "text", text: { content: docId } }] };
  const amount = notionAmount(input.amountEx ?? "");
  if (amount !== null) properties["Invoice Amount (Exc.GST)"] = { number: amount };
  return properties;
}

export type NotionInvoiceRow = {
  pageId: string;
  number: string;
  status: string;
  invoiceType: string;
  docId: string;
  /** Current PDF ID for this invoice type. Empty when that field is blank. */
  pdfId?: string;
  paidDate?: string;
};

/** The page whose Invoice ID is this number. Another page on the job is not a match. */
export function invoicePageForNumber(rows: readonly NotionInvoiceRow[], number: string): { page: NotionInvoiceRow } | { missing: true } | { error: string } {
  const wanted = number.trim();
  if (!wanted) return { error: "The invoice has no number. The invoice page was not updated." };
  const matches = rows.filter((row) => row.number === wanted);
  if (matches.length > 1) return { error: "More than one invoice page has this number. Nothing else was written." };
  if (matches.length === 1 && matches[0]) return { page: matches[0] };
  return { missing: true };
}

/** The unsent Draft for this job and type. A sent or paid page is not reused. */
export function matchingUnsentDraft(rows: readonly NotionInvoiceRow[], type: string): NotionInvoiceRow | null {
  const wanted = type || "general";
  return rows.find((row) => row.status === notionDraftStatus && row.invoiceType === wanted && row.number.trim()) ?? null;
}
