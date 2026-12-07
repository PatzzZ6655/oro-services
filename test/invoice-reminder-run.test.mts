import assert from "node:assert/strict";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";

function row(input: { id: string; number: string; business: "emoro" | "emporo"; test: boolean; due: string; reminded?: string; paid?: string }) {
  return {
    id: input.id,
    number: input.number,
    business: input.business,
    job_id: "job-1",
    is_test: input.test,
    property_address: input.test ? "TEST 1 Test Street" : "12 Real Street",
    sections: { invoiceType: "final", dueDate: input.due, paidAt: input.paid ?? "", reminderSentAt: input.reminded ?? "" },
    sent: true,
  };
}

test("automatic reminders send a TEST job only to the test inbox, and send nothing real while the switch is off", async () => {
  const sent: { to: string; cc: string }[] = [];
  const query = (async (sql: string) => {
    if (sql.includes("FROM platform.billing_docs d")) {
      return [
        row({ id: "11111111-1111-1111-1111-111111111111", number: "TEST_INV_S001", business: "emoro", test: true, due: "2026-11-01" }),
        row({ id: "22222222-2222-2222-2222-222222222222", number: "EMB_INV_0171", business: "emoro", test: false, due: "2026-11-01" }),
      ];
    }
    if (sql.includes("reminderSentAt") && sql.includes("UPDATE")) return [{ id: "11111111-1111-1111-1111-111111111111" }];
    return [];
  }) as Query;
  const summary = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.deepEqual(sent, [{ to: "zhuyubskl@gmail.com", cc: "" }]);
  assert.equal(summary.sent, 1);
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0171")?.reason, "real invoices are off");
  assert.equal(JSON.stringify(summary).includes("jane@agency.com"), false);
  assert.equal(JSON.stringify(summary).includes("Hi there"), false);
});

test("a dry run does not send, and a real job sends only when the invoice switch is on", async () => {
  const sent: { to: string; cc: string }[] = [];
  const query = (async (sql: string) => {
    if (sql.includes("FROM platform.billing_docs d")) {
      return [row({ id: "22222222-2222-2222-2222-222222222222", number: "EMB_INV_0171", business: "emoro", test: false, due: "2026-11-01" })];
    }
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "22222222-2222-2222-2222-222222222222" }];
    return [];
  }) as Query;
  const preview = await runInvoiceReminders({
    query,
    env: { PLATFORM_INVOICE_LIVE: "1" },
    today: "2026-12-20",
    dryRun: true,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(preview.invoices[0]?.result, "would send");
  const live = await runInvoiceReminders({
    query,
    env: { PLATFORM_INVOICE_LIVE: "1" },
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.deepEqual(sent, [{ to: "jane@agency.com", cc: "info.emoro@orosvc.com" }]);
  assert.equal(live.sent, 1);
  const off = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async () => {
      sent.push({ to: "should-not", cc: "" });
      return true;
    },
  });
  assert.equal(off.sent, 0);
  assert.equal(off.invoices[0]?.reason, "real invoices are off");
  assert.equal(sent.length, 1);
});
