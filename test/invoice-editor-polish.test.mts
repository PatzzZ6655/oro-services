import assert from "node:assert/strict";
import test from "node:test";
import {
  applyInvoicePolishGuard,
  buildInvoiceEditorPreview,
  emptyInvoiceEditorDraft,
  handleInvoicePolishPost,
  lockedFieldsUnchanged,
  parseInvoiceEditorDraft,
  parseInvoicePolishRequest,
  polishInvoiceNarratives,
} from "@/lib/platform/invoices/editor/index";

function pricedDraft() {
  return parseInvoiceEditorDraft({
    ...emptyInvoiceEditorDraft(new Date("2026-12-26T01:00:00.000Z")),
    billingEntity: "emoro",
    kind: "general",
    customerName: "Northside Agency",
    recipientEmail: "pm@example.com",
    serviceIds: ["emp-plumb-unclog-waste-basin"],
    totalOnSiteMinutes: 60,
    workCompleted: "Cleared the basin waste and replaced the trap O-ring.",
    recommendation: "Wipe the trap each quarter.",
  });
}

const injected = {
  workCompleted: "Attended and cleared the basin waste.",
  recommendation: "Keep the trap clear.",
  billingEntity: "emporo",
  legalName: "Hacked Pty Ltd",
  abn: "00 000 000 000",
  bank: { accountName: "Hacked", bsb: "000-000", accountNumber: "000000" },
  invoiceNumber: "HACK_INV_9999",
  recipientEmail: "attacker@example.com",
  lines: [{ label: "Free work", amountExGstCents: 1 }],
  gstCents: 1,
  subtotalExGstCents: 1,
  totalIncGstCents: 1,
  rates: 1,
};

test("the polish request parser keeps narrative text and ignores injected locked fields", () => {
  const parsed = parseInvoicePolishRequest({
    instruction: "Make it softer and shorter for the PM",
    draft: pricedDraft(),
    ...injected,
  });
  assert.equal(parsed.draft.billingEntity, "emoro");
  assert.equal(parsed.draft.recipientEmail, "pm@example.com");
  assert.equal(parsed.draft.invoiceNumber, "EMB_INV_DRAFT");
  assert.equal(parsed.draft.workCompleted, "Attended and cleared the basin waste.");
});

test("AI polish cannot alter entity, ABN, bank details, invoice number, lines, GST, totals, or recipient email", () => {
  const preview = buildInvoiceEditorPreview(pricedDraft());
  const guarded = applyInvoicePolishGuard(preview, injected);
  assert.equal(guarded.workCompleted, "Attended and cleared the basin waste.");
  assert.equal(guarded.recommendation, "Keep the trap clear.");
  assert.equal(guarded.locked.billingEntity, "emoro");
  assert.equal(guarded.locked.legalName, "Emoro Building Pty Ltd");
  assert.equal(guarded.locked.abn, "36 695 596 019");
  assert.deepEqual(guarded.locked.bank, {
    accountName: "Emoro Building Pty Ltd",
    bsb: "033-070",
    accountNumber: "659901",
  });
  assert.equal(guarded.locked.invoiceNumber, preview.locked.invoiceNumber);
  assert.equal(guarded.locked.recipientEmail, "pm@example.com");
  assert.equal(guarded.locked.gstCents, 3000);
  assert.equal(guarded.locked.subtotalExGstCents, 30000);
  assert.equal(guarded.locked.totalIncGstCents, 33000);
  assert.equal(guarded.locked.lines[0]?.amountExGstCents, 30000);
  assert.equal(lockedFieldsUnchanged(preview.locked, guarded.locked), true);
  assert.equal(guarded.entity.abn, "36 695 596 019");
  assert.equal(guarded.invoiceNumber, preview.invoiceNumber);
  assert.equal(guarded.recipientEmail, "pm@example.com");
});

test("a mock Gemini payload that injects locked fields is stripped before the preview is returned", async () => {
  const fetchImpl: typeof fetch = async () => Response.json({
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify(injected),
        }],
      },
    }],
  });
  const result = await polishInvoiceNarratives({
    instruction: "Rewrite work completed cleanly in plain English",
    draft: pricedDraft(),
  }, {
    env: { GEMINI_API_KEY: "test-gemini-key" },
    fetchImpl,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.workCompleted, "Attended and cleared the basin waste.");
  assert.equal(result.preview.locked.abn, "36 695 596 019");
  assert.equal(result.preview.locked.invoiceNumber, "EMB_INV_DRAFT");
  assert.equal(result.preview.locked.recipientEmail, "pm@example.com");
  assert.equal(result.preview.locked.totalIncGstCents, 33000);
  assert.equal(result.preview.entity.bank.accountNumber, "659901");
});

test("polish fails closed with a clear message when no Gemini key is configured", async () => {
  const missing = await handleInvoicePolishPost({
    instruction: "Make it shorter",
    draft: pricedDraft(),
  }, { env: {} });
  assert.equal(missing.status, 503);
  assert.equal(missing.body.ok, false);
  assert.match(String(missing.body.message), /GEMINI_API_KEY/);
});

test("the polish handler returns only guarded narrative fields from a hostile model body", async () => {
  const handled = await handleInvoicePolishPost({
    instruction: "Make it softer",
    draft: pricedDraft(),
    abn: "00 000 000 000",
    totalIncGstCents: 1,
  }, {
    env: { GEMINI_SMS_API_KEY: "test-gemini-key" },
    fetchImpl: async () => Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(injected) }] } }],
    }),
  });
  assert.equal(handled.status, 200);
  assert.equal(handled.body.workCompleted, "Attended and cleared the basin waste.");
  const preview = handled.body.preview as ReturnType<typeof buildInvoiceEditorPreview>;
  assert.equal(preview.locked.abn, "36 695 596 019");
  assert.equal(preview.recipientEmail, "pm@example.com");
  assert.equal(preview.locked.totalIncGstCents, 33000);
});
