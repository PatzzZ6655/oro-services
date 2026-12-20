import { issueInvoice, type InvoiceBusiness, type NumberLedger } from "@/lib/platform/invoices/numbering";
import { invoiceDueDate, printedInvoiceNumber, taxInvoiceTokens, type InvoiceKind, type TokenFill } from "@/lib/platform/invoices/tokens";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

export type IssueJob = {
  id: string;
  business: InvoiceBusiness;
  title: string;
  customer: string;
  address: string;
  description: string;
};

export type InvoiceDraft = {
  ok: true;
  number: string;
  printed: string;
  revision: number;
  amountEx: string;
  gst: string;
  total: string;
  due: string;
  reminderDue: string;
  tokens: TokenFill[];
  ledger: NumberLedger;
  business: InvoiceBusiness;
  jobId: string;
  issueDate: string;
  kind: InvoiceKind;
  external: "none";
};

/** Builds one invoice preview. Drive, Gmail, Make, Notion, and QuickBooks are not called. */
export function issueDraft(ledger: NumberLedger, input: { job: IssueJob; kind: InvoiceKind; amountEx: string; who: string; when: string; taken?: ReadonlySet<string> }): InvoiceDraft | { ok: false; reason: string; ledger: NumberLedger } {
  const testJob = /^TEST\b/i.test(input.job.title.trim()) || /^TEST\b/i.test(input.job.address.trim());
  const issued = issueInvoice(ledger, {
    business: input.job.business,
    jobId: input.job.id,
    amount: input.amountEx,
    who: input.who,
    when: input.when,
    why: "Issue",
    taken: input.taken,
    testJob,
  });
  if (!issued.ok) return { ok: false, reason: issued.reason, ledger };
  const issueDate = input.when.slice(0, 10);
  const tokens = taxInvoiceTokens({
    business: input.job.business,
    kind: input.kind,
    customerName: input.job.customer,
    address: input.job.address,
    invoiceId: issued.number,
    issueDate,
    amountExGst: input.amountEx,
    scopeArea: withoutScreenshotNote(input.job.description),
  });
  const gst = tokens.find((token) => token.token === "gst_amount" || token.token === "project_gst" || token.token === "gst_on_deposit")?.value ?? "";
  const total = tokens.find((token) => token.token === "total_inc_gst" || token.token === "project_total_inc_gst" || token.token === "deposit_total_incl")?.value ?? "";
  if (!gst || !total) return { ok: false, reason: "Enter an amount before issuing.", ledger };
  return {
    ok: true,
    number: issued.number,
    printed: printedInvoiceNumber(issued.number, input.kind),
    revision: 1,
    amountEx: tokens.find((token) => token.token === "subtotal_ex_gst" || token.token === "project_total_ex_gst" || token.token === "project_total_excl")?.value ?? input.amountEx,
    gst,
    total,
    due: invoiceDueDate(issueDate, "current") ?? "",
    reminderDue: invoiceDueDate(issueDate, "historical") ?? "",
    tokens,
    ledger: issued.ledger,
    business: input.job.business,
    jobId: input.job.id,
    issueDate,
    kind: input.kind,
    external: "none",
  };
}
