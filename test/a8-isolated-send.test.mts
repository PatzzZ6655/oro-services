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
import { a8TestEnv, a8TestGate, a8TrustedExportContext, exportedPdfFixture } from "./a8-exported-pdf";
import { bindIsolatedExportedPdf } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS } from "@/lib/platform/invoices/native-v4-ids";

async function openA8Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

test("isolated A8 send stays off by default and never enables real sending", async () => {
  const trusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801" });
  const result = await enqueueIsolatedA8InvoiceSend({
    query: null,
    env: {},
    notionId: "iso-1",
    recipient: "test@example.invalid",
    liveRevisionId: trusted.artifact.revisionId,
    artifact: trusted.artifact,
    registry: trusted.registry,
    liveReader: trusted.liveReader,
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
    const trusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801" });
    const artifact = trusted.artifact;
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
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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
    const undoTrusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S899" });
    const undoQueued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "iso-undo",
      recipient: "undo@example.invalid",
      liveRevisionId: undoTrusted.artifact.revisionId,
      now: new Date("2026-12-27T02:00:00.000Z"),
      artifact: undoTrusted.artifact,
      registry: undoTrusted.registry,
      liveReader: undoTrusted.liveReader,
    });
    const undone = await cancelIsolatedA8InvoiceSend({
      query: db.query,
      outboxId: undoQueued.outboxId!,
      notionId: "iso-undo",
      business: "emoro",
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
    const trusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801" });
    const good = trusted.artifact;
    const revision = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: "rev-other",
      artifact: good,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
    });
    assert.equal(revision.ok, false);

    const missingRevision = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: "",
      artifact: good,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
    });
    assert.equal(missingRevision.ok, false);
    assert.equal(missingRevision.reason, "revision_mismatch");

    const wrongNumber = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_WRONG" });
    const number = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: wrongNumber.artifact.revisionId,
      artifact: wrongNumber.artifact,
      registry: wrongNumber.registry,
      liveReader: wrongNumber.liveReader,
    });
    assert.equal(number.ok, false);
    assert.equal(number.reason, "invoice_mismatch");

    const wrongAmount = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801", amountExGst: "10.00" });
    const amount = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: wrongAmount.artifact.revisionId,
      artifact: wrongAmount.artifact,
      registry: wrongAmount.registry,
      liveReader: wrongAmount.liveReader,
    });
    assert.equal(amount.ok, false);
    assert.equal(amount.reason, "amount_mismatch");

    const forgedBytes = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801", revisionId: "rev-forged" });
    const forged = bindIsolatedExportedPdf({
      ...good,
      taxInvoicePdf: forgedBytes.taxInvoicePdf,
      companionPdf: forgedBytes.companionPdf,
    });
    const forgedEnqueue = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: good.revisionId,
      artifact: forged,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
    });
    assert.equal(forgedEnqueue.ok, false);

    const wrongParent = await a8TrustedExportContext({
      invoiceNumber: "TEST_INV_S801",
      liveParentFolderId: ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS[0],
    });
    const parentEnqueue = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: wrongParent.artifact.revisionId,
      artifact: wrongParent.artifact,
      registry: wrongParent.registry,
      liveReader: wrongParent.liveReader,
    });
    assert.equal(parentEnqueue.ok, false);

    const wrongBrand = await a8TrustedExportContext({
      invoiceNumber: "TEST_INV_S801",
      liveBusiness: "emporo",
    });
    const brandEnqueue = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "mis-1",
      recipient: "test@example.invalid",
      liveRevisionId: wrongBrand.artifact.revisionId,
      artifact: wrongBrand.artifact,
      registry: wrongBrand.registry,
      liveReader: wrongBrand.liveReader,
    });
    assert.equal(brandEnqueue.ok, false);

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
      registry: trusted.registry,
      liveReader: trusted.liveReader,
    });
    assert.equal(queued.ok, true);
    await db.query(`UPDATE platform.invoices SET amount_ex_gst = '10.00' WHERE notion_id = 'mis-1'`);
    const drifted = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "mis-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: good.revisionId,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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

test("dispatch rejects missing liveRevisionId, forged registry SHA, and wrong live parent", async () => {
  const db = await openA8Pg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('disp-1', 'emoro', 'TEST_INV_S801', 'Draft', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('disp-1', 'auto_mapped', 1)`,
    );
    const trusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801" });
    const queuedAt = new Date("2026-12-27T06:00:00.000Z");
    const queued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "disp-1",
      recipient: "test@example.invalid",
      liveRevisionId: trusted.artifact.revisionId,
      artifact: trusted.artifact,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      now: queuedAt,
    });
    assert.equal(queued.ok, true);

    const missing = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "disp-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: "",
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      taxInvoiceSha256: trusted.artifact.taxInvoiceSha256,
      companionSha256: trusted.artifact.companionSha256,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "revision_mismatch");

    const forged = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801", revisionId: "rev-forged" });
    const forgedDispatch = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "disp-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: trusted.artifact.revisionId,
      registry: forged.registry,
      liveReader: trusted.liveReader,
      taxInvoiceSha256: trusted.artifact.taxInvoiceSha256,
      companionSha256: trusted.artifact.companionSha256,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(forgedDispatch.ok, false);

    const wrongParent = await a8TrustedExportContext({
      invoiceNumber: "TEST_INV_S801",
      liveParentFolderId: ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS[0],
    });
    const parentDispatch = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "disp-1",
      business: "emoro",
      queuedAt,
      liveRevisionId: trusted.artifact.revisionId,
      registry: trusted.registry,
      liveReader: wrongParent.liveReader,
      taxInvoiceSha256: trusted.artifact.taxInvoiceSha256,
      companionSha256: trusted.artifact.companionSha256,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(parentDispatch.ok, false);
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
    const trusted = await a8TrustedExportContext({
      invoiceNumber: draft.invoiceNumber,
      amountExGst,
    });
    const artifact = trusted.artifact;
    const unconfirmed = await stageInvoiceEditorSendIsolated(draft, { lifecycle: emptyInvoiceLifecycle(), outbox: null }, {
      query: db.query,
      env: a8TestEnv(),
      notionId: "stage-1",
      confirmed: false,
      liveRevisionId: artifact.revisionId,
      artifact,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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
        registry: trusted.registry,
        liveReader: trusted.liveReader,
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
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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
