import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { invoiceListActions, invoiceOutsideSendPlan } from "@/lib/jobs-app/doc-list";
import { confirmedInvoicePaidDate } from "@/lib/platform/billing/invoice-paid";
import { notionInvoiceDeskState } from "@/lib/platform/invoices/sent-status";

const row = { jobId: "synthetic-job", number: "EMB_INV_0001", status: "Draft", invoiceType: "general", sent: false, paidAt: "", pdfUrl: "https://example.test/invoice.pdf" };

test("document actions reflect evidence and require an unambiguous linked invoice", () => {
  assert.equal(invoiceListActions(row).markOutside, true);
  assert.equal(invoiceListActions({ ...row, pdfUrl: "" }).markOutside, false);
  assert.equal(invoiceListActions({ ...row, number: "Invoice", jobId: "" }).identified, false);
  for (const value of Object.values(invoiceListActions(row, true))) assert.equal(value, false);
  assert.equal(invoiceListActions({ ...row, status: "Sent", sent: false }).markPaid, true);
  assert.equal(invoiceListActions({ ...row, status: "Overdue", sent: false }).markPaid, true);
  for (const status of ["Refund", "Bad Debt", "Combined", "Void", "Credited", "Superseded"]) {
    const actions = invoiceListActions({ ...row, status, sent: true });
    assert.equal(actions.markOutside, false);
    assert.equal(actions.markPaid, false);
    assert.equal(actions.prepareEmail, false);
    assert.equal(invoiceOutsideSendPlan({ ...row, status }).ok, false);
  }
  const paid = invoiceListActions({ ...row, status: "Paid (Stage 1)", paidAt: "2026-07-01" });
  assert.equal(paid.markOutside, false);
  assert.equal(paid.markPaid, false);
  assert.equal(paid.undoPaid, true);
});

test("Outside-send plan rejects unrecognized and already-sent statuses", () => {
  for (const status of ["", "Overdue", "Sent", "Paid (Final)", "Unknown"]) assert.equal(invoiceOutsideSendPlan({ ...row, status }).ok, false);
  for (const status of ["Draft", "Draft Send", "Ready to send (Final)", "Ready ro send (Stage 1)", "Ready to send (Deposit)_Webhook"]) assert.equal(invoiceOutsideSendPlan({ ...row, status }).ok, true);
  assert.equal(notionInvoiceDeskState("Overdue", "").sent, true);
  assert.equal(notionInvoiceDeskState("Sent", "").sent, true);
});

test("payment date must be explicitly confirmed, real and not in the future in Melbourne", () => {
  const now = new Date("2026-12-31T13:30:00Z");
  for (const value of ["", "2026-02-30", "2026-12-32", "31/12/2026", "2027-01-02"]) assert.equal(confirmedInvoicePaidDate(value, now), null);
  assert.equal(confirmedInvoicePaidDate("2026-07-24", now), "2026-07-24");
  assert.equal(confirmedInvoicePaidDate("2027-01-01", now), "2027-01-01");
});

test("both server payment paths validate the actual date before changing records or moving PDFs", () => {
  const writer = readFileSync(new URL("../src/lib/platform/invoices/status-write.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const list = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  assert.match(writer, /if \(paid && !paidDate\) return fail/);
  assert.match(writer, /matches.length !== 1/);
  assert.match(writer, /invoiceStatusIsPaid\(target.status\) \|\| target.paidDate/);
  assert.match(writer, /input.currentStatus\?\.trim\(\) !== target.status.trim\(\)/);
  assert.match(writer, /supplied.replace\(\/-\/g, ""\) !== found.replace/);
  assert.doesNotMatch(writer, /pageId \|\| input.pageId/);
  assert.ok(route.indexOf("if (paying && !actualPaidDate)") < route.indexOf("const moved = await movePdfParent"));
  assert.match(list, /Actual paid date/);
  assert.match(list, /paidOn: needsPaidDate \? paidOn : ""/);
  assert.match(list, /!confirmedInvoicePaidDate\(payOn\)/);
});
