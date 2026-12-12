import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { invoiceCountsAsSent } from "@/lib/platform/billing/invoice-doc";

test("a TEST dry run does not count as sent, and a real email does", () => {
  assert.equal(invoiceCountsAsSent("TEST_INV_S011", true, false), true);
  assert.equal(invoiceCountsAsSent("TEST_INV_S011", false, false), false);
  assert.equal(invoiceCountsAsSent("TEST_INV_S011", false, true), true);
  assert.equal(invoiceCountsAsSent("EMB_INV_0200", true, false), true);
});

test("the invoice dry run does not mark sent or write the sent status", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const dry = route.slice(route.indexOf("input.dryRun === true && !testJob"), route.indexOf("const pdfUrl"));
  assert.equal(dry.includes("markInvoiceSent"), false);
  assert.equal(dry.includes("writeNotionInvoiceSent"), false);
  assert.match(dry, /Dry run only/);
  const marker = readFileSync(new URL("../src/lib/platform/billing/invoice-doc.ts", import.meta.url), "utf8");
  assert.match(marker, /emailed: true/);
});
