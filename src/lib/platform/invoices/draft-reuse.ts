export type InvoiceReuseRow = {
  invoiceNumber: string;
  invoiceType: string;
  docId: string;
  sent: boolean;
  paidAt?: string;
};

export type InvoiceReuseDraft = {
  number: string;
  docId: string;
  invoiceType: string;
  status: string;
  pageId: string;
};

/** An unsent draft of this type may be continued. A sent invoice's number and Doc are left alone. */
export function invoiceDraftReuse(input: {
  type: string;
  rows: readonly InvoiceReuseRow[];
  notion?: InvoiceReuseDraft | null;
}): { reuseNumber: string; existingDocId: string; pageId: string } {
  const type = input.type || "general";
  const closed = (row: InvoiceReuseRow) => row.sent || Boolean(row.paidAt);
  const sentNumbers = new Set(input.rows.filter(closed).map((row) => row.invoiceNumber));
  const sentDocs = new Set(input.rows.filter((row) => closed(row) && row.docId).map((row) => row.docId));
  const open = input.rows.find((row) => (row.invoiceType || "general") === type && !closed(row));
  const notion = input.notion
    && input.notion.status === "Draft"
    && (input.notion.invoiceType || "general") === type
    && input.notion.number
    && !sentNumbers.has(input.notion.number)
    ? input.notion
    : null;
  const reuseNumber = open?.invoiceNumber || notion?.number || "";
  let existingDocId = "";
  if (open?.docId && !sentDocs.has(open.docId)) existingDocId = open.docId;
  else if (notion && (!open || notion.number === open.invoiceNumber) && notion.docId && !sentDocs.has(notion.docId)) existingDocId = notion.docId;
  const pageId = notion && (!reuseNumber || notion.number === reuseNumber) ? notion.pageId : "";
  return { reuseNumber, existingDocId, pageId };
}

/** The number the wizard should show. A draft that will be reused comes before a fresh number. */
export function previewInvoiceNumber(input: { reuse: string; gap: string; fresh: string }): string {
  const reuse = input.reuse.trim();
  if (/^(?:TEST_INV_S\d+|EMB_INV_\d+|EMP_INV_\d+)$/.test(reuse)) return reuse;
  const gap = input.gap.trim();
  if (/^TEST_INV_S\d+$/.test(gap)) return gap;
  return input.fresh.trim();
}

/** The PDF name belongs to this invoice. A different invoice number is not replaced or trashed. */
export function invoicePdfReplaceAllowed(title: string, number: string): boolean {
  const found = title.match(/TEST_INV_S\d+|TEST_CN_S\d+|EMB_INV_\d+|EMP_INV_\d+/);
  if (!found) return true;
  return found[0] === number.trim();
}
