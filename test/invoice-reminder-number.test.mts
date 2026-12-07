import assert from "node:assert/strict";
import test from "node:test";
import { nextRealInvoiceNumber, realNumberHint } from "@/lib/platform/billing/invoice-number";
import { overdueLabel, reminderDaysAfterDue, reminderEmail, reminderIsDue } from "@/lib/platform/billing/invoice-reminder";
import { invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";

test("the next real invoice number is one past the highest Make or Drive number, and a TEST number is not used", () => {
  assert.equal(nextRealInvoiceNumber("emoro", []), "EMB_INV_0170");
  assert.equal(nextRealInvoiceNumber("emporo", []), "EMP_INV_0138");
  assert.equal(nextRealInvoiceNumber("emoro", [
    "EMB_INV_0169_old",
    "Tax Invoice EMB_INV_0250_F",
    "EMP_INV_0400",
    "TEST_INV_S008",
  ]), "EMB_INV_0251");
  assert.equal(nextRealInvoiceNumber("emporo", ["EMP_INV_0137 something", "EMB_INV_0999"]), "EMP_INV_0138");
  assert.equal(realNumberHint("emoro", ["EMB_INV_0180"]), "Next real number would be EMB_INV_0181. It is not used.");
});

test("a reminder follows Make: one Final reminder, 15 days after the due date, and paid stops it", () => {
  const due = "2026-12-01";
  assert.equal(reminderDaysAfterDue, 15);
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-01", sent: true, paid: false }), "");
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-04", sent: true, paid: false }), "Overdue 3 days");
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-20", sent: true, paid: true }), "");
  assert.equal(reminderIsDue({ type: "final", dueDate: due, today: "2026-12-16", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "final", dueDate: due, today: "2026-12-17", sent: true, paid: false, reminded: false }), true);
  assert.equal(reminderIsDue({ type: "final", dueDate: due, today: "2026-12-20", sent: true, paid: false, reminded: true }), false);
  assert.equal(reminderIsDue({ type: "final", dueDate: due, today: "2026-12-20", sent: true, paid: true, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "deposit", dueDate: due, today: "2026-12-20", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "general", dueDate: due, today: "2026-12-20", sent: true, paid: false, reminded: false }), false);
  const emoro = reminderEmail({ business: "emoro", number: "TEST_INV_S001", address: "TEST 1 Test Street" });
  const emporo = reminderEmail({ business: "emporo", number: "TEST_INV_S001", address: "TEST 1 Test Street" });
  assert.equal(emoro.to, invoiceTestRecipient);
  assert.equal(emporo.to, invoiceTestRecipient);
  assert.match(emoro.text, /^Hi there,/);
  assert.match(emporo.text, /^Dear Team,/);
  assert.match(emoro.subject, /^Invoice Payment Overdue TEST_INV_S001_TEST 1 Test Street_Emoro Building$/);
  assert.equal(emoro.text.includes("Dear Jean"), false);
  assert.equal(emoro.text.includes("Dear {{ContactName}}"), false);
});
