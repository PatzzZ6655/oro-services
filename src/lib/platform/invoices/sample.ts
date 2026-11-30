import { compareTaxInvoice, type RealDoc } from "@/lib/platform/invoices/compare";
import { creditNumberPending, creditPaid, editAmountPlan, emptyLedger, issueInvoice, reviseUnpaid, sequenceSeeds } from "@/lib/platform/invoices/numbering";
import { scheduleNoticeRecipients } from "@/lib/platform/invoices/schedule-rule";
import { dataExceptions, makeBugs, taxInvoiceQuirks, taxInvoiceTokens, type InvoiceSource } from "@/lib/platform/invoices/tokens";

const general: InvoiceSource = {
  business: "emoro",
  kind: "general",
  customerName: "Test Client",
  address: "1 Test Street",
  invoiceId: "EMB_INV_0170",
  issueDate: "2026-11-01",
  amountExGst: "1000",
  scopeArea: "Kitchen",
};

const docs: RealDoc[] = [
  { id: "doc-general", docId: "doc-1", docName: "EMB_INV_0170", docText: "EMB_INV_0170 Test Client 1 Test Street 1000.00 due 2026-12-01" },
  { id: "doc-final-doubled", docId: "doc-2", docName: "EMB_INV_0038_F_F", docText: "EMB_INV_0038_F_F Test Client 1 Test Street 1000.00 due 2026-12-02" },
  { id: "doc-empty-amount", docId: "doc-3", docName: "EMB_INV_0040", docText: "EMB_INV_0040 Test Client 1 Test Street due 2026-12-01" },
  { id: "doc-typo", docId: "doc-4", docName: "EMB_IVN_0004", docText: "EMB_IVN_0004" },
];

const sources: InvoiceSource[] = [
  general,
  { ...general, kind: "final", invoiceId: "EMB_INV_0038", issueDate: "2026-11-02" },
  { ...general, invoiceId: "EMB_INV_0040", amountExGst: "" },
  { ...general, invoiceId: "EMB_IVN_0004" },
];

export function sampleInvoiceReport() {
  const compare = sources.map((source, index) => compareTaxInvoice(source, docs[index]!));
  const issued = issueInvoice(emptyLedger(), { business: "emoro", jobId: "job-1", amount: "1000.00", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "First invoice" });
  const ledger = issued.ok ? reviseUnpaid(issued.ledger, { number: issued.number, amount: "1200.00", reason: "Agreed extra work", who: "Pat", when: "2026-11-30T01:00:00.000Z" }) : emptyLedger();
  const paid = { ...ledger, versions: ledger.versions.map((item) => item.number === issued.number && item.revision === ledger.versions.at(-1)?.revision ? { ...item, paid: true } : item) };
  const credited = issued.ok ? creditPaid(paid, { number: issued.number, jobId: "job-1", business: "emoro", replacementAmount: "900.00", reason: "Paid amount was wrong", who: "Pat", when: "2026-11-30T02:00:00.000Z" }) : null;
  const fresh = issueInvoice(emptyLedger(), { business: "emoro", jobId: "job-2", amount: "800.00", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "Open invoice" });
  const edited = fresh.ok ? editAmountPlan(fresh.ledger, { business: "emoro", jobId: "job-2", number: fresh.number, newAmount: "850.00", reason: "Measured quantity changed", who: "Pat", when: "2026-11-30T03:00:00.000Z", reminderSent: false }) : null;
  return {
    quirks: taxInvoiceQuirks,
    bugs: makeBugs,
    exceptions: dataExceptions,
    creditPending: creditNumberPending,
    seeds: sequenceSeeds,
    tokens: taxInvoiceTokens(general),
    compare,
    matches: compare.filter((row) => row.status === "match").length,
    mismatches: compare.filter((row) => row.status === "mismatch").length,
    missing: compare.filter((row) => row.status === "missing").length,
    exceptionCount: compare.filter((row) => row.status === "exception").length,
    number: issued.ok ? issued.number : "",
    revision: issued.ok ? paid.versions.filter((item) => item.number === issued.number && item.kind === "invoice").length : 0,
    credit: credited?.credit ?? "",
    replacement: credited?.replacement ?? "",
    edit: edited?.plan ?? { version: null, creditNumber: "", replacementNumber: "", pdf: "", quickbooks: "", reminder: "" },
    kept: scheduleNoticeRecipients("created", [
      { id: "tenant", role: "tenant", bookedIntro: true, ccPm: false },
      { id: "pm", role: "pm", bookedIntro: true, ccPm: false },
    ]).map((person) => person.id),
  };
}
