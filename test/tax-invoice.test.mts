import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareTaxInvoice } from "@/lib/platform/invoices/compare";
import { creditNumberPending, creditPaid, editAmountPlan, emptyLedger, formatInvoiceNumber, issueInvoice, reviseUnpaid, sequenceSeeds } from "@/lib/platform/invoices/numbering";
import { scheduleNoticeRecipients } from "@/lib/platform/invoices/schedule-rule";
import { sampleInvoiceReport } from "@/lib/platform/invoices/sample";
import { applyTokens, deriveMoney, invoiceDueDate, issueDocument, makeBugs, printedInvoiceNumber, taxInvoiceQuirks, taxInvoiceTokens, tokenValue, type InvoiceSource } from "@/lib/platform/invoices/tokens";

const source: InvoiceSource = {
  business: "emoro",
  kind: "general",
  customerName: "Test Client",
  address: "1 Test Street",
  invoiceId: "EMB_INV_0038",
  issueDate: "2026-11-01",
  amountExGst: "1000",
  scopeArea: "Kitchen",
};

const who = { who: "Pat", when: "2026-11-30T00:00:00.000Z" };

test("printed numbers use the suffix once, and the subtotal comes from Exc.GST", () => {
  const general = taxInvoiceTokens(source);
  assert.equal(tokenValue(general, "subtotal_ex_gst"), "1000.00");
  assert.equal(general.find((item) => item.token === "subtotal_ex_gst")?.notionField, "Invoice Amount (Exc.GST)");
  assert.equal(general.some((item) => item.notionField === "Invoice Amount"), false);
  assert.equal(tokenValue(general, "gst_amount"), "100.00");
  assert.equal(tokenValue(general, "total_inc_gst"), "1100.00");
  assert.equal(tokenValue(general, "due_date"), "2026-12-01");
  const deposit = taxInvoiceTokens({ ...source, kind: "deposit" });
  assert.equal(tokenValue(deposit, "invoice_no"), "EMB_INV_0038");
  assert.equal(applyTokens("No invoice_no_D", deposit), "No EMB_INV_0038_D");
  assert.equal(tokenValue(deposit, "deposit_total_incl"), "550.00");
  assert.equal(tokenValue(deposit, "balance_incl"), "550.00");
  const finalTokens = taxInvoiceTokens({ ...source, kind: "final" });
  assert.equal(tokenValue(finalTokens, "invoice_number"), "EMB_INV_0038");
  assert.equal(applyTokens("Ref invoice_number_F", finalTokens), "Ref EMB_INV_0038_F");
  assert.equal(applyTokens("Ref invoice_number_F", finalTokens).includes("_F_F"), false);
  const emporoDeposit = taxInvoiceTokens({ ...source, business: "emporo", kind: "deposit", invoiceId: "EMP_INV_0130" });
  assert.equal(tokenValue(emporoDeposit, "invoice_no"), "EMP_INV_0130_D");
  assert.equal(applyTokens("No invoice_no", emporoDeposit), "No EMP_INV_0130_D");
  const emporoFinal = taxInvoiceTokens({ ...source, business: "emporo", kind: "final", invoiceId: "EMP_INV_0130" });
  assert.equal(tokenValue(emporoFinal, "invoice_number"), "EMP_INV_0130_F");
  const stage = taxInvoiceTokens({ ...source, kind: "stage1" });
  assert.equal(tokenValue(stage, "invoice_number"), "EMB_INV_0038");
  assert.equal(applyTokens("Stage invoice_number_S1", stage), "Stage EMB_INV_0038_S1");
  assert.equal(applyTokens("Stage invoice_number_S2", taxInvoiceTokens({ ...source, kind: "stage2" })), "Stage EMB_INV_0038_S2");
  assert.equal(stage.filter((item) => item.token === "invoice_date").length, 1);
  assert.equal(stage.at(-2)?.token, "invoice_date");
  assert.equal(stage.at(-1)?.token, "scope_area");
  assert.equal(tokenValue(stage, "project_total_ex_gst"), "1000.00");
  const emporoGeneral = taxInvoiceTokens({ ...source, business: "emporo", kind: "general", invoiceId: "EMP_INV_0130" });
  assert.equal(tokenValue(emporoGeneral, "gst_amount"), "100.00");
  assert.equal(tokenValue(emporoGeneral, "subtotal_ex_gst"), "1000.00");
  assert.equal(printedInvoiceNumber("EMB_INV_0037", "deposit"), "EMB_INV_0037_D");
  assert.equal(printedInvoiceNumber("EMB_INV_0037", "stage1"), "EMB_INV_0037_S1");
  assert.equal(printedInvoiceNumber("EMB_INV_0037", "stage2"), "EMB_INV_0037_S2");
  assert.equal(printedInvoiceNumber("EMB_INV_0037", "final"), "EMB_INV_0037_F");
  assert.match(makeBugs[0] ?? "", /_F_F/);
  assert.equal(taxInvoiceQuirks.some((line) => line.includes("Invoice Amount,")), false);
  const odd = deriveMoney("100.05");
  assert.equal(odd?.gst, "10.01");
  assert.equal(odd?.inc, "110.06");
  assert.equal(odd?.halfEx, "50.03");
  assert.equal(invoiceDueDate("2026-11-01", "current"), "2026-12-01");
  assert.equal(invoiceDueDate("2026-11-01", "historical"), "2026-12-16");
});

test("a doc is blocked when the amount is missing or a placeholder remains", () => {
  const open = issueDocument("Work {{scope_area}} total {{subtotal_ex_gst}}", { ...source, business: "emporo", scopeArea: "" });
  assert.equal(open.ok, false);
  if (!open.ok) assert.deepEqual(open.missing, ["{{scope_area}}"]);
  const filled = issueDocument("Work {{scope_area}}", { ...source, business: "emporo", scopeArea: "Bathroom" });
  assert.equal(filled.ok, true);
  if (filled.ok) assert.equal(filled.text, "Work Bathroom");
  const blank = issueDocument("{{subtotal_ex_gst}}", { ...source, amountExGst: " " });
  assert.equal(blank.ok, false);
  if (!blank.ok) assert.deepEqual(blank.missing, ["amount"]);
});

test("compare reads the doc, treats an empty amount as missing, and keeps data exceptions out of the bug count", () => {
  const report = sampleInvoiceReport();
  assert.equal(report.matches, 1);
  assert.equal(report.mismatches, 1);
  assert.equal(report.missing, 1);
  assert.equal(report.exceptionCount, 1);
  assert.deepEqual(report.compare[1]?.mismatches, ["invoice number"]);
  const doc = { id: "a", docId: "doc", docName: "EMB_INV_0038", docText: "EMB_INV_0038 Test Client 1 Test Street 1000.00 2026-12-01" };
  assert.equal(compareTaxInvoice(source, doc).match, true);
  assert.equal(compareTaxInvoice({ ...source, amountExGst: "" }, doc).status, "missing");
  assert.equal(compareTaxInvoice(source, { ...doc, docText: doc.docText.replace("2026-12-01", "2026-12-16") }, { due: "historical" }).match, true);
  assert.equal(compareTaxInvoice(source, { ...doc, docText: doc.docText.replace("2026-12-01", "1 December 2026") }).match, true);
  assert.equal(compareTaxInvoice(source, { ...doc, docText: doc.docText.replace("2026-12-01", "2026-12-16") }).mismatches.includes("due date"), true);
  assert.equal(compareTaxInvoice({ ...source, kind: "final" }, { ...doc, docName: "EMB_INV_0038_F_F", docText: "EMB_INV_0038_F_F Test Client 1 Test Street 1000.00 2026-12-01" }).mismatches.includes("invoice number"), true);
  assert.equal(compareTaxInvoice({ ...source, invoiceId: "Invoice" }, doc).status, "exception");
  assert.equal(compareTaxInvoice({ ...source, invoiceId: "EMB_IVN_0004" }, doc).exception, "typo prefix");
  assert.equal(compareTaxInvoice(source, { ...doc, docId: "" }).exception, "draft folder doc missing");
  assert.equal(compareTaxInvoice({ ...source, kind: "deposit", invoiceId: "EMB_INV_0010" }, { ...doc, docName: "EMB_INV_0010", docText: "EMB_INV_0010 Test Client" }).exception, "deposit doc without _D");
  assert.equal(compareTaxInvoice({ ...source, address: "1 Test Street " }, doc).exception, "trailing address space");
  const maple = {
    id: "EMB_INV_0169",
    docId: "doc",
    docName: "EMB_INV_0169_6 Maple Gr, MITCHAM_2026-11-29_Emoro Building",
    docText: "Invoice No: EMB_INV_0169\nInvoice Date:  2026-11-29\nDue Date:  2026-12-29\nSubtotal (excl. GST):\n$ 233\nGST (10%):\n$ 23.30\nTOTAL (incl. GST) — AMOUNT DUE:\n$ 256.30",
  };
  assert.equal(compareTaxInvoice({ ...source, invoiceId: "EMB_INV_0169", issueDate: "2026-11-29", amountExGst: "", customerName: "", address: "" }, maple).match, true);
  const richmond = {
    id: "EMB_INV_0166",
    docId: "doc",
    docName: "EMB_INV_0166",
    docText: "Invoice No: EMB_INV_0166\nDue Date:  2027-01-09\nSubtotal (excl. GST): $ 496\nGST (10%): $ 49.60",
  };
  assert.equal(compareTaxInvoice({ ...source, invoiceId: "EMB_INV_0166", issueDate: "2026-11-25", amountExGst: "", customerName: "", address: "" }, richmond, { due: "historical" }).match, true);
  const stage = {
    id: "EMB_INV_0159",
    docId: "doc",
    docName: "EMB_INV_0159_S2",
    docText: "Invoice No: EMB_INV_0159_S2\nPayment Terms: 7 days from invoice date\nAMOUNT DUE THIS STAGE: $ 3,217.50",
  };
  assert.equal(compareTaxInvoice({ ...source, invoiceId: "EMB_INV_0159", kind: "stage2", issueDate: "2026-11-15", amountExGst: "", customerName: "", address: "" }, stage, { due: "historical" }).match, true);
});

test("a TEST job does not move the real invoice or credit counter", () => {
  const issued = issueInvoice(emptyLedger(), { business: "emoro", jobId: "test-job", amount: "10.00", ...who, why: "Test", testJob: true });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.equal(issued.number, "TEST_INV_S001");
  assert.equal(issued.ledger.next.emoro.invoice, 176);
  assert.equal(issued.ledger.next.emoro.credit, 1);
  const credited = creditPaid(issued.ledger, { number: issued.number, jobId: "test-job", business: "emoro", replacementAmount: "9.00", reason: "Wrong", who: "Pat", when: "2026-11-30T02:00:00.000Z", basReported: true, testJob: true });
  assert.equal(credited?.credit, "TEST_CN_S001");
  assert.equal(credited?.replacement, "TEST_INV_S002");
  assert.equal(credited?.ledger.next.emoro.invoice, 176);
  assert.equal(credited?.ledger.next.emoro.credit, 1);
});

test("each company has its own counter, a job keeps one base, and a used number is refused", () => {
  assert.deepEqual(sequenceSeeds, { emoro: 176, emporo: 138 });
  assert.match(creditNumberPending, /EMB_CN_0001/);
  const first = issueInvoice(emptyLedger(), { business: "emoro", jobId: "job-1", amount: "1000.00", ...who, why: "First" });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const again = issueInvoice(first.ledger, { business: "emoro", jobId: "job-1", amount: "10.00", ...who, why: "Stage" });
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.equal(again.number, "EMB_INV_0176");
  assert.equal(again.created, false);
  assert.equal(again.ledger.next.emoro.invoice, 177);
  const second = issueInvoice(again.ledger, { business: "emoro", jobId: "job-2", amount: "10.00", ...who, why: "Second" });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(first.number, "EMB_INV_0176");
  assert.equal(second.number, "EMB_INV_0177");
  const plumbing = issueInvoice(second.ledger, { business: "emporo", jobId: "job-9", amount: "10.00", ...who, why: "Plumbing" });
  assert.equal(plumbing.ok, true);
  if (!plumbing.ok) return;
  assert.equal(plumbing.number, "EMP_INV_0138");
  assert.equal(formatInvoiceNumber("emporo", 1, "credit"), "EMP_CN_0001");
  const refused = issueInvoice(emptyLedger(), { business: "emoro", jobId: "job-3", amount: "10.00", ...who, why: "Taken", taken: new Set(["EMB_INV_0176"]) });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.ledger.next.emoro.invoice, 176);
  assert.match(refused.reason, /platform\.invoices/);
  const revised = reviseUnpaid(first.ledger, { number: first.number, amount: "1200.00", reason: "Extra", who: "Pat", when: "2026-11-30T01:00:00.000Z" });
  const kept = revised.versions.filter((item) => item.number === first.number);
  assert.deepEqual(kept.map((item) => item.revision), [1, 2]);
  const paid = { ...revised, versions: revised.versions.map((item) => item.revision === 2 ? { ...item, paid: true } : item) };
  const credited = creditPaid(paid, { number: first.number, jobId: "job-1", business: "emoro", replacementAmount: "900.00", reason: "Wrong", who: "Pat", when: "2026-11-30T02:00:00.000Z" });
  assert.equal(credited?.credit, "EMB_CN_0001");
  assert.equal(credited?.replacement, "EMB_INV_0177");
  assert.equal(reviseUnpaid(paid, { number: first.number, amount: "1", reason: "no", who: "Pat", when: "2026-11-30T03:00:00.000Z" }).versions.length, paid.versions.length);
  const edit = editAmountPlan(first.ledger, { business: "emoro", jobId: "job-1", number: first.number, newAmount: "850.00", reason: "Measure", who: "Pat", when: "2026-11-30T03:00:00.000Z", reminderSent: true });
  assert.match(edit.plan.pdf, /Nothing is copied in Drive/);
  assert.match(edit.plan.quickbooks, /not called/);
  assert.match(edit.plan.reminder, /not be sent again/);
  const applied = readFileSync(new URL("../db/migrations/008_platform_invoice_numbers.sql", import.meta.url), "utf8");
  const followUp = readFileSync(new URL("../db/migrations/009_platform_invoice_number_fixes.sql", import.meta.url), "utf8");
  assert.match(applied, /br-soft-paper-a7pdzxfd \(p0-platform-copy\)/);
  assert.match(applied, /CREATE TABLE IF NOT EXISTS platform.invoice_versions/);
  assert.equal(applied.includes("DROP"), false);
  assert.match(followUp, /numeric\(12,2\)/);
  assert.match(followUp, /SET DEFAULT gen_random_uuid\(\)::text/);
  assert.match(followUp, /'emoro', 170/);
  assert.match(followUp, /'emporo', 138/);
  assert.equal(followUp.includes("DROP"), false);
});

test("an already booked intro skips the first schedule confirmation, not an update", () => {
  const people = [
    { id: "tenant", role: "tenant" as const, bookedIntro: true, ccPm: false },
    { id: "customer", role: "customer" as const, bookedIntro: true, ccPm: false },
    { id: "pm-open", role: "pm" as const, bookedIntro: true, ccPm: false },
    { id: "pm-copied", role: "pm" as const, bookedIntro: true, ccPm: true },
    { id: "new-tenant", role: "tenant" as const, bookedIntro: false, ccPm: false },
  ];
  assert.deepEqual(scheduleNoticeRecipients("created", people).map((person) => person.id), ["pm-open", "new-tenant"]);
  assert.equal(scheduleNoticeRecipients("updated", people).length, people.length);
});
