import assert from "node:assert/strict";
import test from "node:test";
import { classifyReminder, reminderEmail, reminderSendTarget, type ReminderCandidate } from "@/lib/platform/billing/invoice-reminder";
import { invoicePdfFields, notionInvoicingJobStatus } from "@/lib/platform/invoices/notion-draft";
import { notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";
import {
  finalReminderHourOpen,
  nativeFinalReminderEnabled,
  nativePdfMoveEnabled,
  nativeReadyToSendEnabled,
  notionReminderSentProperties,
  paidStatusShouldMove,
  pdfMovedField,
} from "@/lib/platform/invoices/make-file";

test("ready-to-send status, PDF field, and job status match Make, including the stage 1 spelling", () => {
  assert.equal(notionSentInvoiceStatus("deposit"), "Sent (Deposit Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("stage1"), "Send (Stage 1 Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("stage2"), "Send (Stage 2 Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("final"), "Sent (Final Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("general"), "Sent (Final Tax Invoice)");
  assert.equal(notionInvoicingJobStatus("deposit"), "Invoicing (deposit)");
  assert.equal(notionInvoicingJobStatus("stage1"), "Invoicing (Stage 1)");
  assert.equal(notionInvoicingJobStatus("stage2"), "Invoicing (Stage 2)");
  assert.equal(notionInvoicingJobStatus("final"), "Invoicing (final)");
  assert.equal(notionInvoicingJobStatus("general"), "Invoicing (final)");
  assert.equal(invoicePdfFields("stage1").id, "PDF ID (Satge 1)");
  assert.equal(nativeReadyToSendEnabled({}), false);
  assert.equal(nativeReadyToSendEnabled({ PLATFORM_NATIVE_READY_TO_SEND: "1" }), true);
});

test("a paid PDF moves only while PDF Moved is still clear", () => {
  assert.equal(pdfMovedField("deposit"), "PDF Moved (deposit)");
  assert.equal(pdfMovedField("stage1"), "PDF Moved (Stage 1)");
  assert.equal(pdfMovedField("stage2"), "PDF Moved (Stage 2)");
  assert.equal(pdfMovedField("final"), "PDF Moved (final)");
  assert.equal(pdfMovedField("general"), "PDF Moved (final)");
  assert.equal(paidStatusShouldMove("Paid (Deposit Tax Invoice)", false), true);
  assert.equal(paidStatusShouldMove("Paid (Deposit)_Webhook", false), true);
  assert.equal(paidStatusShouldMove("Paid (Final Tax Invoice)", true), false);
  assert.equal(paidStatusShouldMove("Sent (Final Tax Invoice)", false), false);
  assert.equal(nativePdfMoveEnabled({ PLATFORM_NATIVE_PDF_MOVE: "1" }), true);
  assert.equal(nativePdfMoveEnabled({}), false);
});

test("final reminder letters stay on the existing wording and a real send is off until the flag", () => {
  const emoro = reminderEmail({ business: "emoro", number: "TEST_INV_S100", address: "TEST 97 Invoice Test St, Mitcham" });
  const emporo = reminderEmail({ business: "emporo", number: "TEST_INV_S100", address: "TEST 97 Invoice Test St, Mitcham" });
  assert.match(emoro.text, /^Hi there, \nThis is a gentle reminder/);
  assert.match(emoro.text, /Kind regards,\nEmoro Building $/);
  assert.match(emporo.text, /^Dear Team, \n/);
  assert.match(emporo.text, /Kind regards,\nEmporo Plumbing$/);
  assert.equal(emoro.subject, "Invoice Payment Overdue TEST_INV_S100_TEST 97 Invoice Test St, Mitcham_Emoro Building");
  assert.equal(emporo.subject, "Invoice Payment Overdue TEST_INV_S100_TEST 97 Invoice Test St, Mitcham_Emporo Plumbing");
  assert.equal(emoro.to, "zhuyubskl@gmail.com");
  const real: ReminderCandidate = {
    id: "1",
    number: "EMB_INV_0100",
    business: "emoro",
    jobId: "job",
    address: "1 Test St",
    issueDate: "2026-01-01",
    sentAt: "2026-01-01",
    type: "final",
    sent: true,
    paid: false,
    reminded: false,
    testJob: false,
  };
  assert.equal(classifyReminder(real, "2026-12-20", true).action, "skip");
  const paidPage: ReminderCandidate = { ...real, notionStatus: "Paid (Final)", notionPaidDate: "" };
  const paidDate: ReminderCandidate = { ...real, notionStatus: "Sent (Final Tax Invoice)", notionPaidDate: "2026-12-13" };
  const platformPaid: ReminderCandidate = { ...real, paid: true, notionStatus: "Sent (Final Tax Invoice)", notionPaidDate: "" };
  for (const row of [paidPage, paidDate, platformPaid]) {
    const decision = classifyReminder(row, "2026-12-20", true, false, "2026-12-13", true, true);
    assert.equal(decision.action, "skip");
    assert.equal(decision.action === "skip" ? decision.reason : "", "paid");
  }
  assert.equal(classifyReminder(real, "2026-12-20", true, false, "2026-12-13", true, true).action, "send");
  const closed = classifyReminder(real, "2026-12-20", true, false, "2026-12-13", true, false);
  assert.equal(closed.action, "skip");
  assert.equal(closed.action === "skip" ? closed.reason : "", "Outside the reminder hour");
  assert.deepEqual(reminderSendTarget({ testJob: false, live: true, business: "emoro", pmEmail: "pm@agency.com", finalLive: true }), {
    to: "pm@agency.com",
    cc: "",
    bcc: "info.emoro@orosvc.com",
  });
  assert.deepEqual(reminderSendTarget({ testJob: true, live: true, business: "emporo", pmEmail: "pm@agency.com", finalLive: true }), {
    to: "zhuyubskl@gmail.com",
    cc: "",
    bcc: "",
  });
  assert.deepEqual(notionReminderSentProperties(true), {
    "reminder send": { checkbox: true },
    Status: { select: { name: "Overdue" } },
  });
  assert.deepEqual(notionReminderSentProperties(false), { "reminder send": { checkbox: true } });
  assert.equal(nativeFinalReminderEnabled({}), false);
  assert.equal(finalReminderHourOpen(new Date("2026-12-13T12:00:00Z"), { PLATFORM_NATIVE_REMINDER_HOUR: "23" }), true);
  assert.equal(finalReminderHourOpen(new Date("2026-12-13T10:00:00Z"), { PLATFORM_NATIVE_REMINDER_HOUR: "23" }), false);
  assert.equal(finalReminderHourOpen(new Date("2026-12-13T10:00:00Z"), {}), true);
});
