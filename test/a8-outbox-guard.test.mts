import assert from "node:assert/strict";
import test from "node:test";
import { invoiceA8OutboxEnabled } from "@/lib/platform/billing/invoice-outbox";
import { loadInvoiceReviewState } from "@/lib/platform/invoices/lifecycle-read";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import type { Query } from "@/lib/jobs/queries";

test("A8 outbox flag stays off unless the value is exactly 1", () => {
  assert.equal(invoiceA8OutboxEnabled({}), false);
  assert.equal(invoiceA8OutboxEnabled({ INVOICE_A8_OUTBOX_ENABLED: "true" }), false);
  assert.equal(invoiceA8OutboxEnabled({ INVOICE_A8_OUTBOX_ENABLED: "1" }), true);
});

test("loadInvoiceReviewState is fail-closed on query error and missing rows", async () => {
  const failing = (async () => {
    throw new Error("db down");
  }) as Query;
  assert.deepEqual(await loadInvoiceReviewState(failing, "inv-1"), { ok: false, reason: "query_error" });
  const missing = (async () => []) as Query;
  assert.deepEqual(await loadInvoiceReviewState(missing, "inv-1"), { ok: false, reason: "missing_row" });
  const present = (async () => [{ review_state: "pending_manual_review" }]) as Query;
  assert.deepEqual(await loadInvoiceReviewState(present, "inv-1"), { ok: true, reviewState: "pending_manual_review" });
});

test("send guard blocks pending, unknown, null amount, mismatch, and query errors even when the read flag is off", async () => {
  const previous = process.env.INVOICE_LIFECYCLE_READ_ENABLED;
  delete process.env.INVOICE_LIFECYCLE_READ_ENABLED;
  try {
    const queryError = (async () => {
      throw new Error("db");
    }) as Query;
    assert.equal((await assertInvoiceSendAllowed(queryError, { notionId: "a", business: "emoro" })).ok, false);

    const missing = (async () => []) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(missing, { notionId: "a", business: "emoro" }), { ok: false, reason: "missing_row" });

    const pending = (async () => [{ notion_id: "a", business: "emoro", amount_ex_gst: "10.00", review_state: "pending_manual_review" }]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(pending, { notionId: "a", business: "emoro" }), { ok: false, reason: "pending_manual_review" });

    const unknown = (async () => [{ notion_id: "a", business: "emoro", amount_ex_gst: "10.00", review_state: "mystery" }]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(unknown, { notionId: "a", business: "emoro" }), { ok: false, reason: "unknown_state" });

    const amount = (async () => [{ notion_id: "a", business: "emoro", amount_ex_gst: null, review_state: "auto_mapped" }]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(amount, { notionId: "a", business: "emoro" }), { ok: false, reason: "unverified_amount" });

    const mismatch = (async () => [{ notion_id: "a", business: "emporo", amount_ex_gst: "10.00", review_state: "auto_mapped" }]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(mismatch, { notionId: "a", business: "emoro" }), { ok: false, reason: "entity_mismatch" });

    const ok = (async () => [{ notion_id: "a", business: "emoro", amount_ex_gst: "10.00", review_state: "auto_mapped" }]) as Query;
    const allowed = await assertInvoiceSendAllowed(ok, { notionId: "a", business: "emoro" });
    assert.equal(allowed.ok, true);
  } finally {
    if (previous === undefined) delete process.env.INVOICE_LIFECYCLE_READ_ENABLED;
    else process.env.INVOICE_LIFECYCLE_READ_ENABLED = previous;
  }
});
