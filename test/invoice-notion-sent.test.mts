import assert from "node:assert/strict";
import test from "node:test";

import { classifyReminder } from "@/lib/platform/billing/invoice-reminder";
import { invoiceStatusWriteAllowed, notionInvoiceFileProperties, notionSentInvoiceProperties, notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";

test("sent invoices use the status Make already writes, and leave the reminder tick alone", () => {
  assert.equal(notionSentInvoiceStatus("final"), "Sent (Final Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("general"), "Sent (Final Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("deposit"), "Sent (Deposit Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("stage1"), "Send (Stage 1 Tax Invoice)");
  assert.equal(notionSentInvoiceStatus("stage2"), "Send (Stage 2 Tax Invoice)");
  const properties = notionSentInvoiceProperties("final", "2026-12-12");
  assert.deepEqual(properties.Status, { select: { name: "Sent (Final Tax Invoice)" } });
  assert.deepEqual(properties["Issue Date"], { date: { start: "2026-12-12" } });
  assert.equal("reminder send" in properties, false);
  assert.equal("Reminder Date" in properties, false);
  const saved = notionInvoiceFileProperties("final", "2026-12-12", { pdfUrl: "https://drive.google.com/file/d/pdf/view", pdfId: "pdf", docId: "doc" });
  assert.equal("Status" in saved, false);
  assert.deepEqual(saved["Issue Date"], { date: { start: "2026-12-12" } });
  assert.deepEqual(saved["URL Final"], { url: "https://drive.google.com/file/d/pdf/view" });
  assert.equal("PDF ID (Final)" in saved, true);
  assert.equal("Doc ID (Final Invoice)" in saved, true);
});

test("a Complete job is not moved by a later deposit, stage, or overdue write", () => {
  assert.equal(invoiceStatusWriteAllowed("Complete", "Invoicing (deposit)_received"), false);
  assert.equal(invoiceStatusWriteAllowed("Complete", "Invoicing (Stage 1)_received"), false);
  assert.equal(invoiceStatusWriteAllowed("Complete", "Overdued"), false);
  assert.equal(invoiceStatusWriteAllowed("Invoicing (final)", "Complete"), true);
  assert.equal(invoiceStatusWriteAllowed("Invoicing (deposit)", "Invoicing (deposit)_received"), true);
});

test("the native reminder never sends a real job, even when the invoice switch is on", () => {
  const real = { id: "1", number: "EMB_INV_0200", business: "emoro" as const, jobId: "job", address: "1 Real St", issueDate: "2026-10-01", sentAt: "2026-10-01", type: "final", sent: true, paid: false, reminded: false, testJob: false };
  assert.equal(classifyReminder(real, "2026-12-20", true).action, "skip");
  const testJob = { ...real, number: "TEST_INV_S001", testJob: true };
  assert.equal(classifyReminder(testJob, "2026-12-20", false).action, "send");
});
