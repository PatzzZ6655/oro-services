import assert from "node:assert/strict";
import test from "node:test";
import {
  decideInvoiceLifecycleWrite,
  type CurrentInvoiceLifecycle,
} from "@/lib/platform/invoices/lifecycle-write";

function current(overrides: Partial<CurrentInvoiceLifecycle> = {}): CurrentInvoiceLifecycle {
  return {
    notionId: "inv-1",
    status: "Paid (Final)",
    paidDate: "2026-11-03",
    amountExGst: "88.00",
    documentStatus: "issued",
    deliveryStatus: "sent",
    paymentStatus: "paid",
    reviewState: "auto_mapped",
    legacyStatusSeen: "Paid (Final)",
    lifecycleVersion: 2,
    lastWriteSource: "manual_paid",
    lastEventAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

test("delayed Notion sync cannot overwrite a confirmed paid status", () => {
  const decision = decideInvoiceLifecycleWrite(current(), {
    notionId: "inv-1",
    status: "Sent (Final Tax Invoice)",
    paidDate: "",
    source: "notion_sync",
    eventAt: "2026-12-21T00:00:00.000Z",
  });
  assert.equal(decision.action, "keep");
  assert.equal(decision.reason, "stale_sync_cannot_unpay");
});

test("late stale events never win over a newer confirmed write", () => {
  const decision = decideInvoiceLifecycleWrite(current(), {
    notionId: "inv-1",
    status: "Overdue",
    paidDate: "",
    source: "notion_sync",
    eventAt: "2026-12-19T00:00:00.000Z",
  });
  assert.equal(decision.action, "keep");
  assert.equal(decision.reason, "stale_event");
});

test("manual adjudication is kept when delayed sync repeats the same legacy status", () => {
  const decision = decideInvoiceLifecycleWrite(current({
    reviewState: "manually_adjudicated",
    lastWriteSource: "manual_status",
  }), {
    notionId: "inv-1",
    status: "Paid (Final)",
    paidDate: "2026-11-03",
    source: "notion_sync",
    eventAt: "2026-12-22T00:00:00.000Z",
  });
  assert.equal(decision.action, "keep");
  assert.equal(decision.reason, "manual_adjudication_protected");
});

test("pending review stays pending when the legacy status is unchanged", () => {
  const decision = decideInvoiceLifecycleWrite(current({
    status: "Paid (Stage 1)",
    paidDate: null,
    paymentStatus: "unpaid",
    reviewState: "pending_manual_review",
    legacyStatusSeen: "Paid (Stage 1)",
    lastWriteSource: "backfill",
  }), {
    notionId: "inv-1",
    status: "Paid (Stage 1)",
    paidDate: "",
    source: "notion_sync",
  });
  assert.equal(decision.action, "keep");
  assert.equal(decision.reason, "pending_unchanged");
});

test("a real manual unpaid write can reverse paid, unlike a stale sync", () => {
  const decision = decideInvoiceLifecycleWrite(current(), {
    notionId: "inv-1",
    status: "Sent (Final Tax Invoice)",
    paidDate: "",
    source: "manual_status",
    eventAt: "2026-12-22T00:00:00.000Z",
  });
  assert.equal(decision.action, "apply");
});
