import assert from "node:assert/strict";
import test from "node:test";
import { nextRealInvoiceNumber, realNumberHint } from "@/lib/platform/billing/invoice-number";
import { overdueLabel, reminderDaysAfterIssue, reminderEmail, reminderIsDue, reminderIssueDate } from "@/lib/platform/billing/invoice-reminder";
import { invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";

test("the next real invoice number is one past the highest Make or Drive number, and a TEST number is not used", () => {
  assert.equal(nextRealInvoiceNumber("emoro", []), "EMB_INV_0200");
  assert.equal(nextRealInvoiceNumber("emporo", []), "EMP_INV_0160");
  assert.equal(nextRealInvoiceNumber("emoro", [
    "EMB_INV_0169_old",
    "Tax Invoice EMB_INV_0250_F",
    "EMP_INV_0400",
    "TEST_INV_S008",
  ]), "EMB_INV_0251");
  assert.equal(nextRealInvoiceNumber("emporo", ["EMP_INV_0137 something", "EMB_INV_0999"]), "EMP_INV_0160");
  assert.equal(realNumberHint("emoro", ["EMB_INV_0180"]), "Next real number would be EMB_INV_0200. It is not used.");
  assert.equal(realNumberHint("emoro", ["EMB_INV_0212"]), "Next real number would be EMB_INV_0213. It is not used.");
});

test("a reminder follows Make: one Final reminder, 45 days after the issue date, and paid stops it", () => {
  const due = "2026-12-01";
  const issued = "2026-10-01";
  assert.equal(reminderDaysAfterIssue, 45);
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-01", sent: true, paid: false }), "");
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-04", sent: true, paid: false }), "Overdue 3 days");
  assert.equal(overdueLabel({ dueDate: due, today: "2026-12-20", sent: true, paid: true }), "");
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, today: "2026-11-14", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, today: "2026-11-15", sent: true, paid: false, reminded: false }), true);
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, today: "2026-10-23", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, today: "2026-11-15", sent: true, paid: false, reminded: true }), false);
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, today: "2026-11-15", sent: true, paid: true, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "deposit", issueDate: issued, today: "2026-12-20", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "general", issueDate: issued, today: "2026-12-20", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIssueDate({ issueDate: "", sentAt: "2026-10-01T16:00:00.000Z" }), "2026-10-02");
  assert.equal(reminderIsDue({ type: "final", issueDate: "", sentAt: "2026-10-01T16:00:00.000Z", today: "2026-11-15", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "final", issueDate: "", sentAt: "2026-10-01T16:00:00.000Z", today: "2026-11-16", sent: true, paid: false, reminded: false }), true);
  assert.equal(reminderIsDue({ type: "final", issueDate: issued, sentAt: "2026-08-01T00:00:00.000Z", today: "2026-09-15", sent: true, paid: false, reminded: false }), false);
  assert.equal(reminderIsDue({ type: "final", issueDate: "", sentAt: "", today: "2026-12-20", sent: true, paid: false, reminded: false }), false);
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
