import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareTaxInvoice } from "@/lib/platform/invoices/compare";
import { creditPaid, editAmountPlan, emptyLedger, formatInvoiceNumber, issueInvoice, reviseUnpaid } from "@/lib/platform/invoices/numbering";
import { scheduleNoticeRecipients } from "@/lib/platform/invoices/schedule-rule";
import { sampleInvoiceReport } from "@/lib/platform/invoices/sample";
import { taxInvoiceTokens, tokenValue, type InvoiceSource } from "@/lib/platform/invoices/tokens";

const source: InvoiceSource = {
  business: "emoro",
  kind: "general",
  customerName: "Test Client",
  address: "1 Test Street",
  invoiceId: "EMB_I_000001",
  issueDate: "2026-11-01",
  dueDate: "2026-12-01",
  amountNumber: "1000",
  amountExGst: "999",
  amountIncGst: "1100",
  gst: "100",
  halfExGst: "500",
  halfGst: "50",
  halfIncGst: "550",
};

test("tax invoice tokens keep each Make mapping, including the amount quirk", () => {
  const general = taxInvoiceTokens(source);
  assert.equal(tokenValue(general, "subtotal_ex_gst"), "1000");
  assert.equal(tokenValue(general, "customer_name"), "Test Client");
  const deposit = taxInvoiceTokens({ ...source, kind: "deposit" });
  assert.equal(tokenValue(deposit, "client_name"), "Test Client");
  assert.equal(tokenValue(deposit, "invoice_no"), "EMB_I_000001");
  assert.equal(tokenValue(deposit, "deposit_total_incl"), "550");
  assert.equal(tokenValue(deposit, "balance_incl"), "550");
  assert.equal(tokenValue(taxInvoiceTokens({ ...source, kind: "final" }), "invoice_number"), "EMB_I_000001_F");
  assert.equal(tokenValue(taxInvoiceTokens({ ...source, business: "emporo", kind: "deposit" }), "invoice_no"), "EMB_I_000001_D");
  assert.equal(taxInvoiceTokens({ ...source, business: "emporo", kind: "general" }).some((item) => item.token === "gst_amount"), false);
  const stage = taxInvoiceTokens({ ...source, kind: "stage1" });
  assert.equal(stage.at(-1)?.token, "invoice_date");
  assert.equal(tokenValue(stage, "project_total_ex_gst"), "999");
});

test("a stored final number without _F is a mismatch, and a matching general invoice is not", () => {
  const report = sampleInvoiceReport();
  assert.equal(report.matches, 2);
  assert.equal(report.mismatches, 1);
  assert.deepEqual(report.compare[1]?.mismatches, ["invoice number"]);
  const same = compareTaxInvoice(source, { id: "a", business: "emoro", kind: "general", invoiceNumber: "EMB_I_000001", issueDate: "2026-11-01T00:00:00.000Z", amountExGst: "1000", customerName: "Test Client", address: "1 Test Street" });
  assert.equal(same.match, true);
});

test("numbers move forward only, an unpaid edit keeps the number, and a paid edit becomes a credit", () => {
  const first = issueInvoice(emptyLedger(), { business: "emoro", amount: "1000", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "First" });
  const second = issueInvoice(first.ledger, { business: "emoro", amount: "10", who: "Pat", when: "2026-11-30T00:00:00.000Z", why: "Second" });
  assert.equal(first.number, "EMB_I_000001");
  assert.equal(second.number, "EMB_I_000002");
  assert.equal(formatInvoiceNumber("emporo", 6, "credit"), "EMP_C_000006");
  const revised = reviseUnpaid(first.ledger, { number: first.number, amount: "1200", reason: "Extra", who: "Pat", when: "2026-11-30T01:00:00.000Z" });
  const kept = revised.versions.filter((item) => item.number === first.number);
  assert.deepEqual(kept.map((item) => item.revision), [1, 2]);
  const paid = { ...revised, versions: revised.versions.map((item) => item.revision === 2 ? { ...item, paid: true } : item) };
  const credited = creditPaid(paid, { number: first.number, business: "emoro", replacementAmount: "900", reason: "Wrong", who: "Pat", when: "2026-11-30T02:00:00.000Z" });
  assert.equal(credited?.credit, "EMB_C_000001");
  assert.equal(credited?.replacement, "EMB_I_000002");
  assert.equal(reviseUnpaid(paid, { number: first.number, amount: "1", reason: "no", who: "Pat", when: "2026-11-30T03:00:00.000Z" }).versions.length, paid.versions.length);
  const edit = editAmountPlan(first.ledger, { business: "emoro", number: first.number, newAmount: "850", reason: "Measure", who: "Pat", when: "2026-11-30T03:00:00.000Z", reminderSent: true });
  assert.match(edit.plan.pdf, /Nothing is copied in Drive/);
  assert.match(edit.plan.quickbooks, /not called/);
  assert.match(edit.plan.reminder, /not be sent again/);
  const sql = readFileSync(new URL("../db/migrations/008_platform_invoice_numbers.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS platform.invoice_versions/);
  assert.equal(sql.includes("DROP"), false);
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
