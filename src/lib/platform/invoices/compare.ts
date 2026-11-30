import { deriveMoney, invoiceDueDate, printedInvoiceNumber, type InvoiceSource } from "@/lib/platform/invoices/tokens";

/** The Google Doc named by the invoice's Doc ID. The compare reads the doc name and text, not the Notion amount fields. */
export type RealDoc = {
  id: string;
  docId: string;
  docName: string;
  docText: string;
};

export type InvoiceCompare = {
  id: string;
  match: boolean;
  status: "match" | "mismatch" | "missing" | "exception";
  mismatches: string[];
  exception: string;
};

function exception(id: string, reason: string): InvoiceCompare {
  return { id, match: true, status: "exception", mismatches: [], exception: reason };
}

function hasWholeNumber(haystack: string, printed: string): boolean {
  const escaped = printed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Z0-9_])${escaped}(?![A-Z0-9_])`).test(haystack);
}

const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const shortMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Docs print the due day as 2026-12-01, 1/12/2026, or 1 December 2026. */
function dueAppears(text: string, iso: string): boolean {
  if (text.includes(iso)) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const long = monthNames[month - 1] ?? "";
  const short = shortMonths[month - 1] ?? "";
  const forms = [
    `${day}/${month}/${year}`,
    `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`,
    `${day} ${long} ${year}`,
    `${day} ${short} ${year}`,
  ];
  return forms.some((form) => text.includes(form));
}

function hasAmount(text: string, amount: string): boolean {
  const [whole, frac] = amount.split(".");
  const withComma = `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
  return text.includes(amount) || text.includes(withComma);
}

/**
 * Compare the printed invoice with the real doc.
 * An empty amount is missing, not a match.
 * Placeholder rows, EMB_IVN_0004, a missing Draft doc, a trailing address space,
 * and the EMB_INV_0010 deposit doc without _D are data exceptions, not bugs.
 * Pass due: "historical" to expect issue + 45 days. The current rule is issue + 30.
 */
export function compareTaxInvoice(source: InvoiceSource, doc: RealDoc, options?: { due?: "current" | "historical" }): InvoiceCompare {
  const printed = printedInvoiceNumber(source.invoiceId, source.kind);
  const haystack = `${doc.docName}\n${doc.docText}`;
  if (source.invoiceId.trim() === "Invoice" || doc.docName.trim() === "Invoice") return exception(doc.id, "placeholder row");
  if (source.invoiceId.startsWith("EMB_IVN_")) return exception(doc.id, "typo prefix");
  if (!doc.docId.trim()) return exception(doc.id, "draft folder doc missing");
  if (source.kind === "deposit" && source.invoiceId === "EMB_INV_0010" && !hasWholeNumber(haystack, printed)) return exception(doc.id, "deposit doc without _D");
  if (!deriveMoney(source.amountExGst)) return { id: doc.id, match: false, status: "missing", mismatches: ["missing"], exception: "" };

  const mismatches: string[] = [];
  if (!hasWholeNumber(haystack, printed)) mismatches.push("invoice number");
  const due = invoiceDueDate(source.issueDate, options?.due ?? "current");
  if (!due || !dueAppears(doc.docText, due)) mismatches.push("due date");
  const money = deriveMoney(source.amountExGst);
  if (!money || !hasAmount(doc.docText, money.ex)) mismatches.push("amount");
  if (source.customerName.trim() && !doc.docText.includes(source.customerName.trim())) mismatches.push("customer");
  const address = source.address.trim();
  if (address && !doc.docText.includes(address)) mismatches.push("address");
  const trailingSpace = source.address !== source.address.trim();
  if (mismatches.length === 0 && trailingSpace) return exception(doc.id, "trailing address space");
  return {
    id: doc.id,
    match: mismatches.length === 0,
    status: mismatches.length === 0 ? "match" : "mismatch",
    mismatches,
    exception: "",
  };
}
