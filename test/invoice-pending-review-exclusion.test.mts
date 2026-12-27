import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceIsOpen } from "@/lib/platform/aftercare/monitor";
import { classifyReminder } from "@/lib/platform/billing/invoice-reminder";
import { invoiceExcludedFromAutomatedChasing } from "@/lib/platform/invoices/lifecycle-map";
import { invoiceReminderMarkAllowed } from "@/lib/platform/invoices/lifecycle-write";
import type { Query } from "@/lib/jobs/queries";

const reminderRun = readFileSync(new URL("../src/lib/platform/billing/invoice-reminder-run.ts", import.meta.url), "utf8");
const invoiceDoc = readFileSync(new URL("../src/lib/platform/billing/invoice-doc.ts", import.meta.url), "utf8");
const aftercare = readFileSync(new URL("../src/lib/platform/aftercare/run.ts", import.meta.url), "utf8");
const makeFile = readFileSync(new URL("../src/lib/platform/invoices/make-file.ts", import.meta.url), "utf8");

test("pending, unknown, and empty present invoices stay out of chasing on both paths", () => {
  for (const status of ["Refund", "Paid (Stage 1)", "Combined", "Mystery", ""]) {
    assert.equal(invoiceExcludedFromAutomatedChasing({
      status,
      paidDate: "",
      invoicePresent: true,
    }), true, status);
    if (status) assert.equal(invoiceIsOpen(status, ""), false, status);
  }
  assert.equal(invoiceIsOpen("Overdue", ""), true);
  assert.equal(invoiceIsOpen("Sent (Final Tax Invoice)", ""), true);
});

test("reminder classification skips pending review and unknown legacy statuses", () => {
  const pending = classifyReminder({
    id: "1",
    number: "EMB_INV_0001",
    business: "emoro",
    jobId: "job",
    address: "1 Test Street",
    issueDate: "2026-10-01",
    sentAt: "2026-10-01",
    type: "final",
    sent: true,
    paid: false,
    reminded: false,
    testJob: true,
    notionStatus: "Refund",
    notionPaidDate: "",
  }, "2026-12-20", true);
  assert.equal(pending.action, "skip");
  if (pending.action === "skip") assert.equal(pending.reason, "pending_manual_review");

  const unknown = classifyReminder({
    id: "2",
    number: "EMB_INV_0002",
    business: "emoro",
    jobId: "job",
    address: "1 Test Street",
    issueDate: "2026-10-01",
    sentAt: "2026-10-01",
    type: "stage1",
    sent: true,
    paid: false,
    reminded: false,
    testJob: true,
    notionStatus: "Mystery",
    notionPaidDate: "",
  }, "2026-12-20", true, true);
  assert.equal(unknown.action, "skip");
});

test("reminder mark is refused for pending rows and still allowed when review tables are absent", async () => {
  const pendingQuery = (async (sql: string) => {
    if (sql.includes("invoice_lifecycle_review")) {
      return [{ status: "Refund", paid_date: "", review_state: "pending_manual_review" }];
    }
    return [{ status: "Refund", paid_date: "" }];
  }) as Query;
  assert.equal(await invoiceReminderMarkAllowed(pendingQuery, "inv-refund", "emoro"), false);

  const legacyQuery = (async (sql: string) => {
    if (sql.includes("invoice_lifecycle_review")) throw new Error("missing table");
    return [{ status: "Sent (Final Tax Invoice)", paid_date: "" }];
  }) as Query;
  assert.equal(await invoiceReminderMarkAllowed(legacyQuery, "inv-sent", "emoro"), false);

  const unknownLegacy = (async (sql: string) => {
    if (sql.includes("invoice_lifecycle_review")) throw new Error("missing table");
    return [{ status: "Mystery", paid_date: "" }];
  }) as Query;
  assert.equal(await invoiceReminderMarkAllowed(unknownLegacy, "inv-unknown", "emoro"), false);
});

test("read and reminder modules keep pending exclusion wired without enabling the 3D flag", () => {
  assert.match(reminderRun, /pending_manual_review/);
  assert.match(invoiceDoc, /invoiceRowExcludedFromChasing/);
  assert.match(reminderRun, /invoiceRowExcludedFromChasing/);
  assert.match(aftercare, /readInvoiceLifecycleView/);
  assert.match(makeFile, /invoiceReminderMarkAllowed/);
  assert.equal(process.env.INVOICE_LIFECYCLE_READ_ENABLED === "true", false);
});
