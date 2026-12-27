import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelIsolatedA8InvoiceSend,
  dispatchIsolatedA8InvoiceAtTestClock,
  enqueueIsolatedA8InvoiceSend,
} from "@/lib/platform/invoices/a8-isolated-send";
import { stageInvoiceEditorSend, stageInvoiceEditorSendIsolated } from "@/lib/platform/invoices/editor/staging";
import { emptyInvoiceEditorDraft, parseInvoiceEditorDraft } from "@/lib/platform/invoices/editor/draft";
import { buildInvoiceEditorPreview } from "@/lib/platform/invoices/editor/preview";
import { emptyInvoiceLifecycle } from "@/lib/platform/invoices/lifecycle";
import { deliverInvoiceEmail, deliverIsolatedA8InvoiceEmail } from "@/lib/platform/billing/invoice-send";
import { sha256Buffer } from "@/lib/platform/billing/invoice-outbox";
import { centsToDollarString } from "@/lib/platform/service-catalogue/money";
import { openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { a8TestEnv, a8TestGate, exportedPdfFixture } from "./a8-exported-pdf";

async function openA8Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

test("isolated A8 send stays off by default and never enables real sending", async () => {
  const artifact = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801" });
  const result = await enqueueIsolatedA8InvoiceSend({
    query: null,
    env: {},
    notionId: "iso-1",
    recipient: "test@example.invalid",
    liveRevisionId: artifact.revisionId,
    artifact,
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

test("isolated A8 pipeline enqueues exported PDF hashes and mock-delivers only on the test clock", async () => {
  const db = await openA8Pg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('iso-1', 'emoro', 'TEST_INV_S801', 'Draft', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('iso-1', 'auto_mapped', 1)`,
    );
    const artifact = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801" });
    const queuedAt = new Date("2026-12-27T01:00:00.000Z");
    const queued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "iso-1",
      recipient: "test@example.invalid",
      liveRevisionId: artifact.revisionId,
      now: queuedAt,
      artifact,
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.status, "queued");
    assert.equal(queued.taxInvoiceSha256, artifact.taxInvoiceSha256);

    const dispatched = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "iso-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: artifact.revisionId,
      taxInvoiceSha256: artifact.taxInvoiceSha256,
      companionSha256: artifact.companionSha256,
      transport: {
        kind: "mock",
        async send(message) {
          assert.equal(message.to, "test@example.invalid");
          assert.equal(message.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf"), true);
          assert.equal(message.attachments[1]?.filename.endsWith("_Work-Summary.pdf"), true);
          assert.equal(sha256Buffer(message.attachments[0]!.content), artifact.taxInvoiceSha256);
          assert.equal(sha256Buffer(message.attachments[1]!.content), artifact.companionSha256);
          return { ok: true, mocked: true };
        },
      },
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.status, "mock_delivered");
    assert.equal(dispatched.productionSent, false);

    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('iso-undo', 'emoro', 'TEST_INV_S899', 'Draft', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('iso-undo', 'auto_mapped', 1)`,
    );
    const undoArtifact = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S899" });
    const undoQueued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "iso-undo",
      recipient: "undo@example.invalid",
      liveRevisionId: undoArtifact.revisionId,
      now: new Date("2026-12-27T02:00:00.000Z"),
      artifact: undoArtifact,
    });
    const undone = await cancelIsolatedA8InvoiceSend({
      query: db.query,
      outboxId: undoQueued.outboxId!,
      now: new Date("2026-12-27T02:01:00.000Z"),
    });
    assert.equal(undone.status, "canceled");
  } finally {
    await db.close();
  }
});

test("exported PDF revision, invoice number, or amount mismatch rejects enqueue and dispatch", async () => {
  const db = await openA8Pg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('mis-1', 'emoro', 'TEST_INV_S801', 'Draft', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('mis-1', 'auto_mapped', 1)`,
    );
    const good = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801" });
    const revision = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: "rev-other",
      artifact: good,
    });
    assert.equal(revision.ok, false);
    assert.equal(revision.reason, "revision_mismatch");

    const number = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: good.revisionId,
      artifact: await exportedPdfFixture({ invoiceNumber: "TEST_INV_WRONG" }),
    });
    assert.equal(number.ok, false);
    assert.equal(number.reason, "invoice_mismatch");

    const amount = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: good.revisionId,
      artifact: await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801", amountExGst: "10.00" }),
    });
    assert.equal(amount.ok, false);
    assert.equal(amount.reason, "amount_mismatch");

    const queuedAt = new Date("2026-12-27T03:00:00.000Z");
    const queued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: good.revisionId,
      now: queuedAt,
      artifact: good,
    });
    assert.equal(queued.ok, true);
    await db.query(`UPDATE platform.invoices SET amount_ex_gst = '10.00' WHERE notion_id = 'mis-1'`);
    const drifted = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "mis-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: good.revisionId,
      taxInvoiceSha256: good.taxInvoiceSha256,
      companionSha256: good.companionSha256,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(drifted.ok, false);
    assert.equal(drifted.reason, "amount_mismatch");
  } finally {
    await db.close();
  }
});

test("isolated staging requires preview.ok and explicit confirmation, then enqueues without dispatch", async () => {
  const db = await openA8Pg();
  try {
    const draft = parseInvoiceEditorDraft({
      ...emptyInvoiceEditorDraft(new Date("2026-12-26T01:00:00.000Z")),
      billingEntity: "emoro",
      customerName: "Northside Agency",
      address: "12 Test Street",
      recipientEmail: "stage@example.invalid",
      invoiceNumber: "TEST_INV_S801",
      serviceIds: ["emp-plumb-unclog-waste-basin"],
    });
    const preview = stageInvoiceEditorSend(draft, { lifecycle: emptyInvoiceLifecycle(), outbox: null });
    assert.equal(preview.ok, true);
    const priced = buildInvoiceEditorPreview(draft);
    const amountExGst = centsToDollarString(priced.pricing!.subtotalExGstCents);
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('stage-1', 'emoro', $1, 'Draft', $2)`,
      [draft.invoiceNumber, amountExGst],
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('stage-1', 'auto_mapped', 1)`,
    );
    const artifact = await exportedPdfFixture({
      invoiceNumber: draft.invoiceNumber,
      amountExGst,
    });
    const unconfirmed = await stageInvoiceEditorSendIsolated(draft, { lifecycle: emptyInvoiceLifecycle(), outbox: null }, {
      query: db.query,
      env: a8TestEnv(),
      notionId: "stage-1",
      confirmed: false,
      liveRevisionId: artifact.revisionId,
      artifact,
      gate: a8TestGate("emoro", "general"),
    });
    assert.equal(unconfirmed.ok, false);

    const badPreview = await stageInvoiceEditorSendIsolated(
      { ...draft, recipientEmail: "" },
      { lifecycle: emptyInvoiceLifecycle(), outbox: null },
      {
        query: db.query,
        env: a8TestEnv(),
        notionId: "stage-1",
        confirmed: true,
        liveRevisionId: artifact.revisionId,
        artifact,
        gate: a8TestGate("emoro", "general"),
      },
    );
    assert.equal(badPreview.ok, false);

    const queued = await stageInvoiceEditorSendIsolated(draft, { lifecycle: emptyInvoiceLifecycle(), outbox: null }, {
      query: db.query,
      env: a8TestEnv(),
      notionId: "stage-1",
      confirmed: true,
      liveRevisionId: artifact.revisionId,
      artifact,
      gate: a8TestGate("emoro", "general"),
      now: new Date("2026-12-27T04:00:00.000Z"),
    });
    assert.equal(queued.ok, true);
    const rows = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE invoice_id = 'stage-1'`);
    assert.equal(rows[0]?.status, "queued");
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
