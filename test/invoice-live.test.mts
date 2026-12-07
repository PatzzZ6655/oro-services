import assert from "node:assert/strict";
import test from "node:test";
import { rollupEmail } from "@/lib/jobs-app/job-record";
import { invoiceSendTarget } from "@/lib/platform/billing/invoice-mail";
import { reminderSendTarget } from "@/lib/platform/billing/invoice-reminder";
import { deliverInvoiceEmail } from "@/lib/platform/billing/invoice-send";
import { invoiceUpdateAllowed } from "@/lib/platform/billing/invoice-doc";
import { invoiceLive, invoiceModuleOpen } from "@/lib/platform/test-job";
import { mapStatus } from "@/lib/job-status/map";

const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);

test("the invoice switch is separate, and a TEST job cannot be emailed to a real address", async () => {
  assert.equal(invoiceLive({}), false);
  assert.equal(invoiceLive({ PLATFORM_INVOICE_LIVE: "0" }), false);
  assert.equal(invoiceLive({ PLATFORM_AUTOMATION_LIVE: "1", PLATFORM_TEST_ONLY_JOBS: "0" }), false);
  assert.equal(invoiceLive({ PLATFORM_INVOICE_LIVE: "1" }), true);
  assert.equal(invoiceModuleOpen(true, {}), true);
  assert.equal(invoiceModuleOpen(false, {}), false);
  assert.equal(invoiceModuleOpen(false, { PLATFORM_INVOICE_LIVE: "1" }), true);
  assert.equal(invoiceUpdateAllowed({ title: "12 Real Street", address: "12 Real Street", invoiceNumber: "EMB_INV_0171" }, { PLATFORM_INVOICE_LIVE: "1" }), "ok");
  assert.equal(invoiceUpdateAllowed({ title: "12 Real Street", address: "12 Real Street", invoiceNumber: "TEST_INV_S001" }, { PLATFORM_INVOICE_LIVE: "1" }), "real-number");
  assert.equal(mapStatus("Overdued")?.label, "Overdued");
  assert.equal(rollupEmail({ rollup: { array: [{ email: "jane@agency.com" }] } }), "jane@agency.com");
  const calls: { to: string; cc?: string }[] = [];
  const sent = await deliverInvoiceEmail({
    testJob: true,
    live: true,
    pmEmail: "jane@agency.com",
    confirm: true,
    alreadySent: false,
    subject: "Tax Invoice",
    text: "Dear Jane,",
    pdf,
    filename: "TEST_INV_S001.pdf",
    send: async (message) => {
      calls.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.equal(sent.to, "zhuyubskl@gmail.com");
  assert.deepEqual(calls, [{ to: "zhuyubskl@gmail.com", cc: "" }]);
  assert.deepEqual(invoiceSendTarget({ testJob: false, live: true, pmEmail: "jane@agency.com" }), { to: "jane@agency.com", cc: "" });
  assert.equal("blocked" in invoiceSendTarget({ testJob: false, live: true, pmEmail: "" }), true);
  assert.equal("blocked" in invoiceSendTarget({ testJob: false, live: false, pmEmail: "jane@agency.com" }), true);
  assert.deepEqual(reminderSendTarget({ testJob: true, live: true, business: "emoro", pmEmail: "jane@agency.com" }), { to: "zhuyubskl@gmail.com", cc: "" });
  assert.deepEqual(reminderSendTarget({ testJob: false, live: true, business: "emoro", pmEmail: "jane@agency.com" }), { to: "jane@agency.com", cc: "info.emoro@orosvc.com" });
  assert.deepEqual(reminderSendTarget({ testJob: false, live: true, business: "emporo", pmEmail: "jane@agency.com" }), { to: "jane@agency.com", cc: "info.emporo@orosvc.com" });
});
