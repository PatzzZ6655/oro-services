import assert from "node:assert/strict";
import test from "node:test";
import { invoiceA8OutboxEnabled, isSyntheticA8Recipient } from "@/lib/platform/billing/invoice-outbox";
import { loadInvoiceReviewState } from "@/lib/platform/invoices/lifecycle-read";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import type { Query } from "@/lib/jobs/queries";

function row(overrides: Record<string, unknown> = {}) {
  return {
    notion_id: "a",
    business: "emoro",
    invoice_number: "TEST_INV_S801",
    amount_ex_gst: "10.00",
    document_status: "draft",
    voided_at: null,
    superseded_by_invoice_id: null,
    status: "Draft",
    inactive: false,
    credit_note_ref: null,
    review_state: "auto_mapped",
    lifecycle_version: 1,
    ...overrides,
  };
}

test("A8 outbox flag stays off unless the value is exactly 1", () => {
  assert.equal(invoiceA8OutboxEnabled({}), false);
  assert.equal(invoiceA8OutboxEnabled({ INVOICE_A8_OUTBOX_ENABLED: "true" }), false);
  assert.equal(invoiceA8OutboxEnabled({ INVOICE_A8_OUTBOX_ENABLED: "1" }), true);
});

test("mock transport accepts only synthetic example.invalid recipients", () => {
  assert.equal(isSyntheticA8Recipient("test@example.invalid"), true);
  assert.equal(isSyntheticA8Recipient("pm@example.com"), false);
  assert.equal(isSyntheticA8Recipient("accounts@orosvc.com"), false);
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

test("send guard blocks pending, unknown, null amount, mismatch, duplicates, and query errors even when the read flag is off", async () => {
  const previous = process.env.INVOICE_LIFECYCLE_READ_ENABLED;
  delete process.env.INVOICE_LIFECYCLE_READ_ENABLED;
  try {
    const queryError = (async () => {
      throw new Error("db");
    }) as Query;
    assert.equal((await assertInvoiceSendAllowed(queryError, { notionId: "a", business: "emoro" })).ok, false);

    const missing = (async () => []) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(missing, { notionId: "a", business: "emoro" }), { ok: false, reason: "missing_row" });

    const pending = (async () => [row({ review_state: "pending_manual_review" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(pending, { notionId: "a", business: "emoro" }), { ok: false, reason: "pending_manual_review" });

    const unknown = (async () => [row({ review_state: "mystery" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(unknown, { notionId: "a", business: "emoro" }), { ok: false, reason: "unknown_state" });

    const amount = (async () => [row({ amount_ex_gst: null })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(amount, { notionId: "a", business: "emoro" }), { ok: false, reason: "unverified_amount" });

    const mismatch = (async () => [row({ business: "emporo" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(mismatch, { notionId: "a", business: "emoro" }), { ok: false, reason: "entity_mismatch" });

    const duplicate = (async () => [row(), row({ notion_id: "a-dup" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(duplicate, { notionId: "a", business: "emoro" }), { ok: false, reason: "duplicate_row" });

    const voided = (async () => [row({ document_status: "void" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(voided, { notionId: "a", business: "emoro" }), { ok: false, reason: "non_sendable_status" });

    const inactive = (async () => [row({ inactive: true, status: "Sent" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(inactive, { notionId: "a", business: "emoro" }), { ok: false, reason: "non_sendable_status" });

    const credited = (async () => [row({ credit_note_ref: "CN-1" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(credited, { notionId: "a", business: "emoro" }), { ok: false, reason: "non_sendable_status" });

    const unknownStatus = (async () => [row({ status: "Mystery" })]) as Query;
    assert.deepEqual(await assertInvoiceSendAllowed(unknownStatus, { notionId: "a", business: "emoro" }), { ok: false, reason: "non_sendable_status" });

    const number = (async () => [row()]) as Query;
    assert.deepEqual(
      await assertInvoiceSendAllowed(number, { notionId: "a", business: "emoro", invoiceNumber: "OTHER" }),
      { ok: false, reason: "invoice_mismatch" },
    );

    const ok = (async () => [row()]) as Query;
    const allowed = await assertInvoiceSendAllowed(ok, { notionId: "a", business: "emoro", invoiceNumber: "TEST_INV_S801" });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.invoiceNumber, "TEST_INV_S801");
      assert.equal(allowed.lifecycleVersion, 1);
    }
  } finally {
    if (previous === undefined) delete process.env.INVOICE_LIFECYCLE_READ_ENABLED;
    else process.env.INVOICE_LIFECYCLE_READ_ENABLED = previous;
  }
});
