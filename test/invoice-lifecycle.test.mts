import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  cancelQueuedInvoiceDelivery,
  creditInvoiceDocument,
  emptyInvoiceLifecycle,
  issueInvoiceDocument,
  legacyInvoiceStatusProjection,
  markInvoiceDeliveryFailed,
  markInvoiceDeliverySent,
  markInvoiceDeliveryUnknown,
  markInvoicePaid,
  queueInvoiceDelivery,
  supersedeInvoiceDocument,
  voidInvoiceDocument,
  type InvoiceLifecycleState,
} from "@/lib/platform/invoices/lifecycle";

const migration = readFileSync(new URL("../db/migrations/056_email_outbox_invoice_lifecycle.sql", import.meta.url), "utf8");

function issued(overrides: Partial<InvoiceLifecycleState> = {}): InvoiceLifecycleState {
  const drafted = emptyInvoiceLifecycle();
  const next = issueInvoiceDocument(drafted);
  assert.equal(next.ok, true);
  if (!next.ok) return drafted;
  return { ...next.state, ...overrides };
}

test("issuing and delivery transitions stay on their own axes", () => {
  const draft = emptyInvoiceLifecycle();
  assert.equal(draft.documentStatus, "draft");
  assert.equal(draft.deliveryStatus, "not_sent");
  assert.equal(draft.paymentStatus, "unpaid");
  const issuedState = issued();
  assert.equal(issuedState.documentStatus, "issued");
  const queued = queueInvoiceDelivery(issuedState);
  assert.equal(queued.ok, true);
  if (!queued.ok) return;
  assert.equal(queued.state.deliveryStatus, "queued_undo");
  assert.equal(queued.state.documentStatus, "issued");
  assert.equal(queued.state.paymentStatus, "unpaid");
  const sent = markInvoiceDeliverySent(queued.state);
  assert.equal(sent.ok, true);
  if (!sent.ok) return;
  assert.equal(sent.state.deliveryStatus, "sent");
  const unknown = markInvoiceDeliveryUnknown(queued.state);
  assert.equal(unknown.ok, true);
  if (!unknown.ok) return;
  assert.equal(unknown.state.deliveryStatus, "delivery_unknown");
  const failed = markInvoiceDeliveryFailed(queued.state);
  assert.equal(failed.ok, true);
  if (!failed.ok) return;
  assert.equal(failed.state.deliveryStatus, "failed");
});

test("canceling an undo-queued email returns delivery to not_sent without touching document or payment", () => {
  const paid = markInvoicePaid(issued({ deliveryStatus: "queued_undo" }), {
    paidAt: "2026-12-26",
    paidAmountCents: 11000,
    invoiceTotalCents: 22000,
    paidSource: "manual",
  });
  assert.equal(paid.ok, true);
  if (!paid.ok) return;
  assert.equal(paid.state.paymentStatus, "part_paid");
  const canceled = cancelQueuedInvoiceDelivery(paid.state);
  assert.equal(canceled.ok, true);
  if (!canceled.ok) return;
  assert.equal(canceled.state.deliveryStatus, "not_sent");
  assert.equal(canceled.state.documentStatus, "issued");
  assert.equal(canceled.state.paymentStatus, "part_paid");
  assert.equal(canceled.state.paidAmountCents, 11000);
  const blocked = cancelQueuedInvoiceDelivery({ ...paid.state, deliveryStatus: "sent" });
  assert.equal(blocked.ok, false);
});

test("an issued unpaid invoice can be voided or superseded with a reason", () => {
  const voided = voidInvoiceDocument(issued(), { reason: "Wrong customer", at: "2026-12-26T02:00:00.000Z" });
  assert.equal(voided.ok, true);
  if (!voided.ok) return;
  assert.equal(voided.state.documentStatus, "void");
  assert.equal(voided.state.voidReason, "Wrong customer");
  assert.equal(voided.state.deliveryStatus, "not_sent");
  assert.equal(voided.state.paymentStatus, "unpaid");

  const superseded = supersedeInvoiceDocument(issued(), { reason: "Amount correction", supersededByInvoiceId: "inv-2" });
  assert.equal(superseded.ok, true);
  if (!superseded.ok) return;
  assert.equal(superseded.state.documentStatus, "superseded");
  assert.equal(superseded.state.supersededByInvoiceId, "inv-2");
  assert.equal(voidInvoiceDocument(issued(), { reason: "  ", at: "2026-12-26T02:00:00.000Z" }).ok, false);
});

test("a paid invoice cannot be silently voided or superseded and needs a credit note", () => {
  const paid = markInvoicePaid(issued({ deliveryStatus: "sent" }), {
    paidAt: "2026-12-26",
    paidAmountCents: 22000,
    invoiceTotalCents: 22000,
    paidSource: "bank",
  });
  assert.equal(paid.ok, true);
  if (!paid.ok) return;
  const voided = voidInvoiceDocument(paid.state, { reason: "Mistake", at: "2026-12-26T03:00:00.000Z" });
  assert.equal(voided.ok, false);
  if (voided.ok) return;
  assert.match(voided.reason, /credit note/i);
  const superseded = supersedeInvoiceDocument(paid.state, { reason: "Mistake", supersededByInvoiceId: "inv-9" });
  assert.equal(superseded.ok, false);
  const credited = creditInvoiceDocument(paid.state, { creditNoteRef: "EMB_CN_0001", reason: "Overcharge" });
  assert.equal(credited.ok, true);
  if (!credited.ok) return;
  assert.equal(credited.state.documentStatus, "credited");
  assert.equal(credited.state.creditNoteRef, "EMB_CN_0001");
  assert.equal(credited.state.paymentStatus, "paid");
});

test("unified Mark as paid records full and partial payments and is idempotent", () => {
  const start = issued({ deliveryStatus: "sent" });
  const partial = markInvoicePaid(start, {
    paidAt: "2026-12-20",
    paidAmountCents: 5000,
    invoiceTotalCents: 22000,
    paidSource: "manual",
  });
  assert.equal(partial.ok, true);
  if (!partial.ok) return;
  assert.equal(partial.state.paymentStatus, "part_paid");
  assert.equal(partial.state.paidAmountCents, 5000);
  assert.equal(partial.state.documentStatus, "issued");
  assert.equal(partial.state.deliveryStatus, "sent");

  const full = markInvoicePaid(partial.state, {
    paidAt: "2026-12-26",
    paidAmountCents: 22000,
    invoiceTotalCents: 22000,
    paidSource: "bank",
  });
  assert.equal(full.ok, true);
  if (!full.ok) return;
  assert.equal(full.state.paymentStatus, "paid");
  assert.equal(full.state.paidSource, "bank");

  const again = markInvoicePaid(full.state, {
    paidAt: "2026-12-26",
    paidAmountCents: 22000,
    invoiceTotalCents: 22000,
    paidSource: "bank",
  });
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.equal(again.idempotent, true);
  assert.equal(again.state.paymentStatus, "paid");
});

test("Mark as paid is rejected on void, superseded, credited, and draft invoices", () => {
  const input = { paidAt: "2026-12-26", paidAmountCents: 22000, invoiceTotalCents: 22000, paidSource: "manual" };
  assert.equal(markInvoicePaid(emptyInvoiceLifecycle(), input).ok, false);
  const voided = voidInvoiceDocument(issued(), { reason: "Duplicate", at: "2026-12-26T02:00:00.000Z" });
  assert.equal(voided.ok, true);
  if (!voided.ok) return;
  assert.equal(markInvoicePaid(voided.state, input).ok, false);
  const superseded = supersedeInvoiceDocument(issued(), { reason: "Replace", supersededByInvoiceId: "inv-3" });
  assert.equal(superseded.ok, true);
  if (!superseded.ok) return;
  assert.equal(markInvoicePaid(superseded.state, input).ok, false);
  const credited = creditInvoiceDocument(issued(), { creditNoteRef: "CN-1", reason: "Credit" });
  assert.equal(credited.ok, true);
  if (!credited.ok) return;
  assert.equal(markInvoicePaid(credited.state, input).ok, false);
});

test("legacy status projection keeps existing Paid and Sent labels", () => {
  assert.equal(legacyInvoiceStatusProjection(emptyInvoiceLifecycle(), "final"), "Draft");
  const queued = queueInvoiceDelivery(issued());
  assert.equal(queued.ok, true);
  if (!queued.ok) return;
  assert.equal(legacyInvoiceStatusProjection(queued.state, "final"), "Ready to send (Final)");
  const sent = markInvoiceDeliverySent(queued.state);
  assert.equal(sent.ok, true);
  if (!sent.ok) return;
  assert.equal(legacyInvoiceStatusProjection(sent.state, "final"), "Sent (Final Tax Invoice)");
  assert.equal(legacyInvoiceStatusProjection(sent.state, "deposit"), "Sent (Deposit Tax Invoice)");
  const paid = markInvoicePaid(sent.state, {
    paidAt: "2026-12-26",
    paidAmountCents: 100,
    invoiceTotalCents: 100,
    paidSource: "manual",
  });
  assert.equal(paid.ok, true);
  if (!paid.ok) return;
  assert.equal(legacyInvoiceStatusProjection(paid.state, "final"), "Paid (Final)");
  assert.equal(legacyInvoiceStatusProjection(paid.state, "stage1"), "Paid (Stage 1)");
  assert.equal(legacyInvoiceStatusProjection({ ...sent.state, paymentStatus: "written_off" }, "final"), "Bad Debt");
});

test("invoice 3D columns are additive and do not rewrite the legacy status column", () => {
  assert.match(migration, /ALTER TABLE platform\.invoices ADD COLUMN IF NOT EXISTS document_status text NOT NULL DEFAULT 'draft'/);
  assert.match(migration, /ALTER TABLE platform\.invoices ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'not_sent'/);
  assert.match(migration, /ALTER TABLE platform\.invoices ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid'/);
  assert.match(migration, /document_status IN \('draft', 'issued', 'void', 'superseded', 'credited'\)/);
  assert.match(migration, /delivery_status IN \('not_sent', 'queued_undo', 'sent', 'delivery_unknown', 'failed'\)/);
  assert.match(migration, /payment_status IN \('unpaid', 'part_paid', 'paid', 'written_off'\)/);
  assert.match(migration, /voided_at timestamptz/);
  assert.match(migration, /void_reason text/);
  assert.match(migration, /superseded_by_invoice_id text/);
  assert.match(migration, /credit_note_ref text/);
  assert.match(migration, /paid_at timestamptz/);
  assert.match(migration, /paid_amount_cents integer/);
  assert.match(migration, /paid_source text/);
  assert.doesNotMatch(migration, /ALTER TABLE platform\.invoices DROP/);
  assert.doesNotMatch(migration, /UPDATE platform\.invoices SET status/);
  assert.doesNotMatch(migration, /ALTER TABLE platform\.billing_docs/);
});
