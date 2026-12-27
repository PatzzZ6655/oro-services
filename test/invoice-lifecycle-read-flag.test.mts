import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  invoiceLifecycleReadEnabled,
  loadInvoiceReviewState,
  readInvoiceLifecycleView,
} from "@/lib/platform/invoices/lifecycle-read";
import type { Query } from "@/lib/jobs/queries";

const readSource = readFileSync(new URL("../src/lib/platform/invoices/lifecycle-read.ts", import.meta.url), "utf8");

test("the 3D read flag stays off unless the value is exactly true", () => {
  assert.equal(invoiceLifecycleReadEnabled({}), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "" }), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "false" }), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "TRUE" }), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "True" }), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "1" }), false);
  assert.equal(invoiceLifecycleReadEnabled({ INVOICE_LIFECYCLE_READ_ENABLED: "true" }), true);
  assert.equal(readSource.includes('=== "true"'), true);
});

test("flag off keeps legacy status and paid_date reads unchanged", () => {
  const view = readInvoiceLifecycleView({
    status: "Sent (Final Tax Invoice)",
    paidDate: "",
    documentStatus: "issued",
    deliveryStatus: "sent",
    paymentStatus: "unpaid",
  }, {});
  assert.equal(view.source, "legacy");
  assert.equal(view.status, "Sent (Final Tax Invoice)");
  assert.equal(view.paidDate, "");
  assert.equal(view.documentStatus, null);
  assert.equal(view.paymentStatus, null);
});

test("flag on still refuses to treat pending review defaults as real lifecycle state", () => {
  const view = readInvoiceLifecycleView({
    status: "Paid (Stage 1)",
    paidDate: "",
    documentStatus: "draft",
    deliveryStatus: "not_sent",
    paymentStatus: "unpaid",
    reviewState: "pending_manual_review",
  }, { INVOICE_LIFECYCLE_READ_ENABLED: "true" });
  assert.equal(view.source, "legacy");
  assert.equal(view.chaseExcluded, true);
  assert.equal(view.status, "Paid (Stage 1)");
  assert.equal(view.paymentStatus, null);
});

test("review load stays fail-closed when the 3D read flag is off", async () => {
  const missing = (async () => []) as Query;
  const loaded = await loadInvoiceReviewState(missing, "inv-missing");
  assert.equal(loaded.ok, false);
});
