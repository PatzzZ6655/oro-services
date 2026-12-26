import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceShowsPriceListQr } from "@/lib/platform/invoices/invoice-qr";
import {
  buildInvoiceEditorPreview,
  emptyInvoiceEditorDraft,
  invoiceEditorCatalogueGroups,
  lockedDraftInvoiceNumber,
  parseInvoiceEditorDraft,
  priceInvoiceEditorDraft,
  stageInvoiceEditorSend,
  undoInvoiceEditorSend,
  markInvoiceEditorPaidPreview,
} from "@/lib/platform/invoices/editor/index";
import { emptyInvoiceLifecycle } from "@/lib/platform/invoices/lifecycle";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";

function draft(overrides: Record<string, unknown> = {}) {
  return parseInvoiceEditorDraft({
    ...emptyInvoiceEditorDraft(new Date("2026-12-26T01:00:00.000Z")),
    customerName: "Northside Agency",
    address: "12 Test Street",
    recipientEmail: "pm@example.com",
    ...overrides,
  });
}

test("catalogue dropdowns stay grouped by trade and ignore billing entity", () => {
  const groups = invoiceEditorCatalogueGroups();
  assert.deepEqual(groups.map((group) => group.tradeCategory), ["plumbing", "specialist_partner", "handyman"]);
  assert.equal(groups[0]?.heading, "Plumbing");
  assert.equal(groups[2]?.heading, "Handyman");
  assert.match(groups[2]?.hint ?? "", /\$80\/hr \+ GST/);
  assert.match(groups[1]?.hint ?? "", /\$550–\$750 inc GST/);
  assert.equal(groups[0]?.items.some((item) => item.serviceId === "emp-plumb-unclog-waste-basin"), true);
  assert.equal(groups[2]?.items.some((item) => item.serviceId === "emb-handy-general-labour"), true);
});

test("a single plumbing task round-trips through the editor pricing engine", () => {
  const priced = priceInvoiceEditorDraft(draft({
    billingEntity: "emporo",
    serviceIds: ["emp-plumb-unclog-waste-basin"],
    totalOnSiteMinutes: 60,
  }));
  assert.equal(priced.error, "");
  assert.equal(priced.pricing?.lines[0]?.label, "Unclogging Waste & Basin Drain with O-Ring Replacement (1-hr Minimum)");
  assert.equal(priced.pricing?.subtotalExGstCents, 30000);
  assert.equal(priced.pricing?.gstCents, 3000);
  assert.equal(priced.pricing?.totalIncGstCents, 33000);
});

test("same-visit combined work discount appears for two plumbing tasks", () => {
  const preview = buildInvoiceEditorPreview(draft({
    billingEntity: "emporo",
    serviceIds: ["emp-plumb-unclog-waste-basin", "emp-plumb-initial-leak-investigation"],
    totalOnSiteMinutes: 90,
  }));
  assert.equal(preview.pricingError, "");
  assert.deepEqual(
    preview.pricing?.lines.map((line) => [line.kind, line.amountExGstCents]),
    [
      ["task_minimum", 30000],
      ["task_minimum", 18000],
      ["additional_time", 6000],
      ["same_visit_discount", -18000],
    ],
  );
  assert.match(preview.pricing?.lines[3]?.label ?? "", /Same-Visit Combined Work Discount/);
  assert.match(preview.pricing?.lines[3]?.label ?? "", /1\.5 hrs/);
  assert.equal(preview.locked.subtotalExGstCents, 36000);
  assert.equal(preview.locked.gstCents, 3600);
  assert.equal(preview.locked.totalIncGstCents, 39600);
});

test("handyman consumables at or under $10 stay included, and materials over $10 take the 30 percent allowance", () => {
  const included = buildInvoiceEditorPreview(draft({
    billingEntity: "emoro",
    serviceIds: ["emb-handy-general-labour"],
    totalOnSiteMinutes: 60,
    materialsCost: "10.00",
  }));
  const includedLine = included.pricing?.lines.at(-1);
  assert.equal(includedLine?.kind, "consumables");
  assert.equal(includedLine?.amountExGstCents, 0);
  assert.equal(included.materialsCustomerLabel, "Consumables (included)");
  assert.equal(included.locked.subtotalExGstCents, 8000);

  const over = buildInvoiceEditorPreview(draft({
    billingEntity: "emoro",
    serviceIds: ["emb-handy-general-labour"],
    totalOnSiteMinutes: 60,
    materialsCost: "10.01",
  }));
  const materials = over.pricing?.lines.at(-1);
  assert.equal(materials?.kind, "materials");
  assert.equal(materials?.amountExGstCents, 1001 + 300);
  assert.equal(over.materialsCustomerLabel.includes("10.01"), false);
  assert.match(over.materialsCustomerLabel, /Materials \(including 30% sourcing, fuel and travel allowance\)/);
  assert.equal(over.locked.subtotalExGstCents, 8000 + 1301);
});

test("billing entity stays decoupled from trade so Emoro can invoice plumbing work", () => {
  const preview = buildInvoiceEditorPreview(draft({
    billingEntity: "emoro",
    kind: "general",
    serviceIds: ["emp-plumb-general-first-hour"],
    totalOnSiteMinutes: 60,
  }));
  assert.equal(preview.entity.legalName, "Emoro Building Pty Ltd");
  assert.equal(preview.entity.abn, "36 695 596 019");
  assert.equal(preview.locked.billingEntity, "emoro");
  assert.equal(preview.pricing?.lines[0]?.tradeCategory, "plumbing");
  assert.equal(preview.invoiceNumber, lockedDraftInvoiceNumber("emoro", "general"));
  const emporo = buildInvoiceEditorPreview(draft({
    billingEntity: "emporo",
    serviceIds: ["emb-handy-door-hardware"],
    totalOnSiteMinutes: 60,
  }));
  assert.equal(emporo.entity.legalName, "Emporo Plumbing Pty Ltd");
  assert.equal(emporo.pricing?.lines[0]?.tradeCategory, "handyman");
});

test("QR eligibility follows General/Final versus Deposit/Stage without changing the Phase 1A helper", () => {
  const helper = readFileSync(new URL("../src/lib/platform/invoices/invoice-qr.ts", import.meta.url), "utf8");
  assert.match(helper, /export function invoiceShowsPriceListQr/);
  for (const kind of ["general", "final"] as const) {
    const preview = buildInvoiceEditorPreview(draft({ kind, serviceIds: ["emp-plumb-unclog-waste-basin"] }), {});
    assert.equal(invoiceShowsPriceListQr(kind), true);
    assert.equal(preview.qr.priceListEligible, true);
    assert.equal(preview.qr.termsQr, true);
  }
  for (const kind of ["deposit", "stage1", "stage2"] as const) {
    const preview = buildInvoiceEditorPreview(draft({ kind, serviceIds: ["emp-plumb-unclog-waste-basin"] }), {
      PRICE_LIST_TOKEN: "test-qr-primary-0001",
    });
    assert.equal(invoiceShowsPriceListQr(kind), false);
    assert.equal(preview.qr.priceListEligible, false);
    assert.equal(preview.qr.priceListQrReady, false);
    assert.match(preview.qr.label, /Deposit and Stage/);
  }
  const ready = buildInvoiceEditorPreview(draft({ kind: "final", serviceIds: ["emp-plumb-unclog-waste-basin"] }), {
    PRICE_LIST_TOKEN: "test-qr-primary-0001",
  });
  assert.equal(ready.qr.priceListQrReady, true);
});

test("undo-send staging stays draft-only and uses the 10-minute outbox window", () => {
  const current = draft({
    serviceIds: ["emp-plumb-unclog-waste-basin"],
    recipientEmail: "pm@example.com",
  });
  const now = new Date("2026-12-26T01:00:00.000Z");
  const staged = stageInvoiceEditorSend(current, { lifecycle: emptyInvoiceLifecycle(), outbox: null }, now);
  assert.equal(staged.ok, true);
  assert.equal(staged.draftOnly, true);
  assert.equal(staged.liveSend, false);
  assert.equal(staged.writesDatabase, false);
  assert.equal(staged.lifecycle.documentStatus, "issued");
  assert.equal(staged.lifecycle.deliveryStatus, "queued_undo");
  assert.equal(staged.undoWindowMs, UNDO_SEND_WINDOW_MS);
  assert.equal(Date.parse(staged.outbox!.scheduledSendAt) - now.getTime(), UNDO_SEND_WINDOW_MS);
  const undone = undoInvoiceEditorSend(current, { lifecycle: staged.lifecycle, outbox: staged.outbox }, now);
  assert.equal(undone.ok, true);
  assert.equal(undone.lifecycle.deliveryStatus, "not_sent");
  assert.equal(undone.outbox?.status, "canceled");
});

test("mark as paid preview refuses a draft invoice", () => {
  const current = draft({ serviceIds: ["emp-plumb-unclog-waste-basin"] });
  const paid = markInvoiceEditorPaidPreview(current, { lifecycle: emptyInvoiceLifecycle(), outbox: null });
  assert.equal(paid.ok, false);
  assert.match(paid.message, /Issue the invoice before marking it paid/);
  assert.equal(paid.lifecycle.paymentStatus, "unpaid");
  assert.equal(paid.liveSend, false);
});
