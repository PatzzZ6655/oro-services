import { compareTaxInvoice, type StoredInvoice } from "@/lib/platform/invoices/compare";
import { creditPaid, editAmountPlan, emptyLedger, issueInvoice, reviseUnpaid } from "@/lib/platform/invoices/numbering";
import { scheduleNoticeRecipients } from "@/lib/platform/invoices/schedule-rule";
import { taxInvoiceQuirks, taxInvoiceTokens, type InvoiceSource } from "@/lib/platform/invoices/tokens";

const blank = { amountNumber: "1000", amountExGst: "1000", amountIncGst: "1100", gst: "100", halfExGst: "500", halfGst: "50", halfIncGst: "550" };

export const sampleSources: InvoiceSource[] = [
  { business: "emoro", kind: "general", customerName: "Test Client", address: "1 Test Street", invoiceId: "EMB_I_000001", issueDate: "2026-11-01", dueDate: "2026-12-01", ...blank },
  { business: "emoro", kind: "final", customerName: "Test Client", address: "1 Test Street", invoiceId: "EMB_I_000002", issueDate: "2026-11-02", dueDate: "2026-12-02", ...blank },
  { business: "emporo", kind: "general", customerName: "Test Client", address: "2 Test Street", invoiceId: "EMP_I_000001", issueDate: "2026-11-03", dueDate: "2026-12-03", ...blank },
];

export const sampleStored: StoredInvoice[] = [
  { id: "stored-general", business: "emoro", kind: "general", invoiceNumber: "EMB_I_000001", issueDate: "2026-11-01", amountExGst: "1000", customerName: "Test Client", address: "1 Test Street" },
  { id: "stored-final", business: "emoro", kind: "final", invoiceNumber: "EMB_I_000002", issueDate: "2026-11-02", amountExGst: "1000", customerName: "Test Client", address: "1 Test Street" },
  { id: "stored-plumbing", business: "emporo", kind: "general", invoiceNumber: "EMP_I_000001", issueDate: "2026-11-03", amountExGst: "1000", customerName: "Test Client", address: "2 Test Street" },
];

export function sampleInvoiceReport() {
  const compare = sampleSources.map((source, index) => compareTaxInvoice(source, sampleStored[index]!));
  let ledger = emptyLedger();
  const issued = issueInvoice(ledger, { business: "emoro", amount: "1000", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "First invoice" });
  ledger = reviseUnpaid(issued.ledger, { number: issued.number, amount: "1200", reason: "Agreed extra work", who: "Pat", when: "2026-11-30T01:00:00.000Z" });
  ledger = { ...ledger, versions: ledger.versions.map((item) => item.revision === ledger.versions.at(-1)?.revision && item.number === issued.number ? { ...item, paid: true } : item) };
  const credited = creditPaid(ledger, { number: issued.number, business: "emoro", replacementAmount: "900", reason: "Paid amount was wrong", who: "Pat", when: "2026-11-30T02:00:00.000Z" });
  const fresh = issueInvoice(emptyLedger(), { business: "emoro", amount: "800", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "Open invoice" });
  const edited = editAmountPlan(fresh.ledger, { business: "emoro", number: fresh.number, newAmount: "850", reason: "Measured quantity changed", who: "Pat", when: "2026-11-30T03:00:00.000Z", reminderSent: false });
  return {
    quirks: taxInvoiceQuirks,
    tokens: taxInvoiceTokens(sampleSources[0]!),
    compare,
    matches: compare.filter((row) => row.match).length,
    mismatches: compare.filter((row) => !row.match).length,
    number: issued.number,
    revision: ledger.versions.filter((item) => item.number === issued.number && item.kind === "invoice").length,
    credit: credited?.credit ?? "",
    replacement: credited?.replacement ?? "",
    edit: edited.plan,
    kept: scheduleNoticeRecipients("created", [
      { id: "tenant", role: "tenant", bookedIntro: true, ccPm: false },
      { id: "pm", role: "pm", bookedIntro: true, ccPm: false },
    ]).map((person) => person.id),
  };
}
