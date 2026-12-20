import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceStatusChoices, invoiceStatusIsPaid, invoiceStatusJobStatus } from "@/lib/jobs-app/invoice-status";
import { invoicePaidJobStatus, notionPaidStatus } from "@/lib/platform/billing/invoice-paid";

test("each invoice type offers its own Paid status and the Notion choices for that company", () => {
  const deposit = invoiceStatusChoices("emoro", "deposit");
  const stage1 = invoiceStatusChoices("emoro", "stage1");
  const stage2 = invoiceStatusChoices("emoro", "stage2");
  const final = invoiceStatusChoices("emoro", "final");
  assert.equal(deposit.includes("Paid (Deposit)_Webhook"), true);
  assert.equal(deposit.includes("Paid (Stage 1)"), false);
  assert.equal(deposit.includes("Paid (Final)"), false);
  assert.equal(stage1.includes("Paid (Stage 1)"), true);
  assert.equal(stage1.includes("Paid (Deposit)_Webhook"), false);
  assert.equal(stage1.includes("Send (Stage 1 Tax Invoice)"), true);
  assert.equal(stage2.includes("Paid (Stage 2)"), true);
  assert.equal(stage2.includes("Paid (Stage 1)"), false);
  assert.equal(final.includes("Paid (Final)"), true);
  assert.equal(final.includes("Paid (Stage 2)"), false);
  assert.equal(deposit.includes("Refund"), true);
  assert.equal(deposit.includes("Combined"), false);
  assert.equal(invoiceStatusChoices("emporo", "deposit").includes("Combined"), true);
  assert.equal(invoiceStatusChoices("emporo", "deposit").includes("Refund"), false);
  assert.equal(invoiceStatusChoices("emoro", "stage1", "Paid (Deposit)").includes("Paid (Deposit)"), true);
  assert.equal(notionPaidStatus("deposit"), "Paid (Deposit)_Webhook");
  assert.equal(notionPaidStatus("stage1"), "Paid (Stage 1)");
  assert.equal(notionPaidStatus("stage2"), "Paid (Stage 2)");
  assert.equal(notionPaidStatus("final"), "Paid (Final)");
});

test("Paid uses the Mark paid job status, Overdue uses Overdued, and Bad Debt leaves the job unchanged", () => {
  assert.equal(invoiceStatusIsPaid("Paid (Stage 1)"), true);
  assert.equal(invoiceStatusIsPaid("Paid (Deposit)_Webhook"), true);
  assert.equal(invoiceStatusJobStatus("deposit", "Paid (Deposit)_Webhook"), invoicePaidJobStatus("deposit", false));
  assert.equal(invoiceStatusJobStatus("stage1", "Paid (Stage 1)"), "Invoicing (Stage 1)_received");
  assert.equal(invoiceStatusJobStatus("stage2", "Paid (Stage 2)"), "Invoicing (Stage 2)_received");
  assert.equal(invoiceStatusJobStatus("final", "Paid (Final)"), "Complete");
  assert.equal(invoiceStatusJobStatus("general", "Paid (Final)", false), null);
  assert.equal(invoiceStatusJobStatus("general", "Paid (Final)", true), "Complete");
  assert.equal(invoiceStatusJobStatus("final", "Overdue"), "Overdued");
  assert.equal(invoiceStatusJobStatus("stage1", "Send (Stage 1 Tax Invoice)"), "Invoicing (Stage 1)");
  assert.equal(invoiceStatusJobStatus("deposit", "Bad Debt"), null);
  assert.equal(invoiceStatusJobStatus("final", "Refund"), null);
  assert.equal(invoiceStatusJobStatus("final", "Draft"), null);
});

test("the tax invoice page edits status from a confirmed dropdown and does not send mail", () => {
  const page = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const writer = readFileSync(new URL("../src/lib/platform/invoices/status-write.ts", import.meta.url), "utf8");
  assert.match(page, /InvoiceStatusControl/);
  assert.match(page, /invoiceStatusChoices/);
  assert.match(page, /mode: "invoiceStatus"/);
  assert.match(page, /deskConfirmAsk\("Change invoice status"\)/);
  assert.match(page, /Mark as paid/);
  assert.match(route, /invoiceStatus/);
  assert.match(route, /writeInvoiceStatus/);
  assert.match(route, /emailed: false/);
  assert.match(writer, /enqueueNotionBackup/);
  assert.match(writer, /br-soft-paper-a7pdzxfd|testBranchId/);
  assert.match(writer, /productionBranchId/);
  assert.equal(writer.includes("sendGmail"), false);
  assert.equal(route.includes("invoiceStatus") && route.includes("sendGmailMessage"), true);
});
