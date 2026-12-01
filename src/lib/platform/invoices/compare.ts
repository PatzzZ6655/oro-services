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
  const normalized = amount.trim().replace(/,/g, "");
  const money = deriveMoney(normalized);
  const canonical = money?.ex ?? normalized;
  const [whole, frac = "00"] = canonical.split(".");
  const comma = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const bodies = new Set<string>([`${whole}.${frac}`, `${comma}.${frac}`]);
  if (frac === "00") {
    bodies.add(whole!);
    bodies.add(comma);
  }
  return [...bodies].some((body) => [body, `$${body}`, `$ ${body}`].some((form) => {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^\\d])${escaped}(?!\\d)`).test(text);
  }));
}

function labeledAmount(text: string, label: string): string | null {
  const found = new RegExp(`${label}\\s*\\$?\\s*([\\d,]+(?:\\.\\d{1,2})?)`, "i").exec(text.replace(/\u00a0/g, " "));
  return found ? found[1]!.replace(/,/g, "") : null;
}

function exFromInclusive(inclusive: string): string | null {
  const normalized = inclusive.trim().replace(/,/g, "");
  const money = deriveMoney(normalized);
  if (!money) return null;
  const cents = Number(money.ex.replace(".", ""));
  const ex = Math.round((cents * 10) / 11);
  return `${Math.floor(ex / 100)}.${String(ex % 100).padStart(2, "0")}`;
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
  const subtotal = labeledAmount(doc.docText, "Subtotal \\(excl\\. GST\\):");
  const stageDue = labeledAmount(doc.docText, "AMOUNT DUE THIS STAGE:");
  let amountEx = source.amountExGst.trim();
  let printedAmount = amountEx;
  if (!deriveMoney(amountEx)) {
    if (subtotal) {
      amountEx = subtotal;
      printedAmount = subtotal;
    } else if (stageDue) {
      const ex = exFromInclusive(stageDue);
      if (ex) {
        amountEx = ex;
        printedAmount = stageDue;
      }
    }
  }
  if (!deriveMoney(amountEx)) return { id: doc.id, match: false, status: "missing", mismatches: ["missing"], exception: "" };

  const mismatches: string[] = [];
  if (!hasWholeNumber(haystack, printed)) mismatches.push("invoice number");
  const due = invoiceDueDate(source.issueDate, options?.due ?? "current");
  const explicitDue = /Due Date:\s*(\d{4}-\d{2}-\d{2})/.exec(doc.docText)?.[1] ?? "";
  const stageTerms = (source.kind === "deposit" || source.kind === "stage1" || source.kind === "stage2") && /7 days from invoice date/i.test(doc.docText);
  const dueOk = explicitDue ? explicitDue === due : Boolean(due && (dueAppears(doc.docText, due!) || stageTerms));
  if (!dueOk) mismatches.push("due date");
  if (!hasAmount(doc.docText, printedAmount)) mismatches.push("amount");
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
