import assert from "node:assert/strict";
import test from "node:test";
import { runIsolatedA8InvoiceSend } from "@/lib/platform/invoices/a8-isolated-send";
import { stageInvoiceEditorSend, stageInvoiceEditorSendIsolated } from "@/lib/platform/invoices/editor/staging";
import { emptyInvoiceEditorDraft, parseInvoiceEditorDraft } from "@/lib/platform/invoices/editor/draft";
import { emptyInvoiceLifecycle } from "@/lib/platform/invoices/lifecycle";
import { defaultNativeV4Modules } from "@/lib/platform/invoices/native-v4-pdf";
import { deliverInvoiceEmail, deliverIsolatedA8InvoiceEmail } from "@/lib/platform/billing/invoice-send";
import { openIsolatedPg } from "./isolated-pg";

async function openA8Pg() {
  return openIsolatedPg({
    migrations: [
      "056_email_outbox_invoice_lifecycle.sql",
      "063_schema_migration_ledger.sql",
      "064_invoice_lifecycle_backfill_audit.sql",
      "066_invoice_lifecycle_atomic_write.sql",
      "065_invoice_lifecycle_backfill.sql",
      "067_a8_mock_outbox_terminal.sql",
    ],
  });
}

test("isolated A8 send stays off by default and never enables real sending", async () => {
  const result = await runIsolatedA8InvoiceSend({
    query: null,
    env: {},
    notionId: "iso-1",
    recipient: "test@example.invalid",
    transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    fixture: {
      business: "emoro",
      kind: "general",
      customerName: "Test Customer",
      address: "1 Test Street",
      invoiceNumber: "TEST_INV_S801",
      issueDate: "2026-12-27",
      amountExGst: "123.45",
      workCompleted: "Synthetic isolated test work.",
      recommendation: "Monitor the synthetic fixture.",
      notes: "Synthetic notes only.",
      modules: defaultNativeV4Modules(),
      dueDays: 14,
    },
  });
  assert.equal(result.reason, "isolated_mode_off");
  assert.equal(result.productionSent, false);
  const isolated = await deliverIsolatedA8InvoiceEmail({
    enabled: false,
    send: async () => {
      throw new Error("real send");
    },
  });
  assert.equal(isolated.sent, false);
  const draft = parseInvoiceEditorDraft({
    ...emptyInvoiceEditorDraft(new Date("2026-12-26T01:00:00.000Z")),
    customerName: "Northside Agency",
    address: "12 Test Street",
    recipientEmail: "pm@example.com",
    serviceIds: ["emp-plumb-unclog-waste-basin"],
  });
  const staged = stageInvoiceEditorSend(draft, { lifecycle: emptyInvoiceLifecycle(), outbox: null });
  assert.equal(staged.draftOnly, true);
  assert.equal(staged.writesDatabase, false);
});

test("isolated A8 pipeline persists dual PDF hashes and mock terminal state", async () => {
  const db = await openA8Pg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('iso-1', 'emoro', 'TEST_INV_S801', 'Sent (Final Tax Invoice)', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('iso-1', 'auto_mapped', 1)`,
    );
    const result = await runIsolatedA8InvoiceSend({
      query: db.query,
      env: { INVOICE_A8_OUTBOX_ENABLED: "1" },
      notionId: "iso-1",
      recipient: "test@example.invalid",
      now: new Date("2026-12-27T01:00:00.000Z"),
      tokenEnv: { PRICE_LIST_TOKEN: "a8-synth-primary-token" },
      transport: {
        kind: "mock",
        async send(message) {
          assert.equal(message.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf"), true);
          assert.equal(message.attachments[1]?.filename.endsWith("_Work-Summary.pdf"), true);
          assert.ok((message.attachments[0]?.content.byteLength ?? 0) > 100);
          return { ok: true, mocked: true };
        },
      },
      fixture: {
        business: "emoro",
        kind: "general",
        customerName: "Test Customer",
        address: "1 Test Street",
        invoiceNumber: "TEST_INV_S801",
        issueDate: "2026-12-27",
        amountExGst: "123.45",
        workCompleted: "Synthetic isolated test work.",
        recommendation: "Monitor the synthetic fixture.",
        notes: "Synthetic notes only.",
        modules: defaultNativeV4Modules(),
        dueDays: 14,
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "mock_delivered");
    assert.equal(result.productionSent, false);
    assert.equal(result.taxInvoiceSha256.length, 64);
    assert.notEqual(result.taxInvoiceSha256, result.companionSha256);

    const undone = await runIsolatedA8InvoiceSend({
      query: db.query,
      env: { INVOICE_A8_OUTBOX_ENABLED: "1" },
      notionId: "iso-1",
      recipient: "undo@example.invalid",
      undo: true,
      now: new Date("2026-12-27T02:00:00.000Z"),
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
      fixture: {
        business: "emoro",
        kind: "general",
        customerName: "Test Customer",
        address: "1 Test Street",
        invoiceNumber: "TEST_INV_S899",
        issueDate: "2026-12-27",
        amountExGst: "123.45",
        workCompleted: "Synthetic isolated test work.",
        recommendation: "Monitor the synthetic fixture.",
        notes: "Synthetic notes only.",
        modules: defaultNativeV4Modules(),
        dueDays: 14,
      },
    });
    assert.equal(undone.status, "canceled");
  } finally {
    await db.close();
  }
});

test("production deliverInvoiceEmail still sends only through the injected transport", async () => {
  const calls: string[] = [];
  const sent = await deliverInvoiceEmail({
    testJob: true,
    confirm: true,
    alreadySent: false,
    subject: "Tax Invoice",
    text: "Dear Team,",
    pdf: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]),
    filename: "TEST_INV_S002.pdf",
    send: async (message) => {
      calls.push(message.to);
      return true;
    },
  });
  assert.equal(sent.sent, true);
  assert.equal(calls.length, 1);
});
