import assert from "node:assert/strict";
import test from "node:test";
import {
  claimAndDispatchInvoiceOutbox,
  dualInvoicePdfAttachments,
  enqueueInvoiceOutbox,
  cancelInvoiceOutbox,
  invoiceOutboxBlindRetryAllowed,
  reconcileInvoiceOutboxNeverFabricatesSent,
} from "@/lib/platform/billing/invoice-outbox";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { renderNativeV4InvoicePdf, defaultNativeV4Modules } from "@/lib/platform/invoices/native-v4-pdf";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";

const NOW = new Date("2026-12-27T01:00:00.000Z");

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

async function seedInvoice(db: Awaited<ReturnType<typeof openA8Pg>>, input: {
  notionId: string;
  business?: "emoro" | "emporo";
  amount?: string | null;
  review?: string;
}) {
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
     VALUES ($1, $2, $3, 'Sent (Final Tax Invoice)', $4)`,
    [input.notionId, input.business ?? "emoro", input.notionId, input.amount === undefined ? "88.00" : input.amount],
  );
  if (input.review !== "") {
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ($1, $2, 1)`,
      [input.notionId, input.review ?? "auto_mapped"],
    );
  }
}

async function realAttachments(invoiceNumber: string) {
  const rendered = await renderNativeV4InvoicePdf({
    business: "emoro",
    kind: "general",
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber,
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  }, { PRICE_LIST_TOKEN: "a8-synth-primary-token" });
  return dualInvoicePdfAttachments({
    invoiceNumber,
    taxInvoicePdf: rendered.taxInvoicePdf,
    companionPdf: rendered.companionPdf,
  });
}

async function enqueue(db: Awaited<ReturnType<typeof openA8Pg>>, notionId: string, invoiceNumber: string, recipient = "test@example.invalid") {
  return enqueueInvoiceOutbox({
    query: db.query,
    notionId,
    business: "emoro",
    invoiceNumber,
    recipient,
    subject: `Tax Invoice ${invoiceNumber}`,
    text: "Synthetic isolated A8 invoice.",
    attachments: await realAttachments(invoiceNumber),
    now: NOW,
  });
}

test("A8 isolated PG applies lifecycle DDL and fail-closed enqueue", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "ok-1" });
    const queued = await enqueue(db, "ok-1", "TEST_INV_S801");
    assert.equal(queued.queued, true);
    assert.equal(queued.row?.status, "queued");
    const again = await enqueue(db, "ok-1", "TEST_INV_S801");
    assert.equal(again.row?.id, queued.row?.id);

    for (const [id, review, amount, business] of [
      ["pending-1", "pending_manual_review", "10.00", "emoro"],
      ["pending-2", "pending_manual_review", "10.00", "emoro"],
      ["pending-3", "pending_manual_review", "10.00", "emoro"],
      ["pending-4", "pending_manual_review", "10.00", "emoro"],
      ["pending-5", "pending_manual_review", "10.00", "emoro"],
      ["pending-6", "pending_manual_review", "10.00", "emoro"],
      ["null-amount", "auto_mapped", null, "emoro"],
      ["mismatch", "auto_mapped", "10.00", "emporo"],
    ] as const) {
      await seedInvoice(db, { notionId: id, review, amount, business });
      const blocked = await enqueueInvoiceOutbox({
        query: db.query,
        notionId: id,
        business: "emoro",
        invoiceNumber: id,
        recipient: "test@example.invalid",
        subject: "Tax Invoice",
        text: "Synthetic",
        attachments: await realAttachments(id),
        now: NOW,
      });
      assert.equal(blocked.blocked, true, id);
    }
  } finally {
    await db.close();
  }
});

test("scoped claim ignores cross-entity and cross-channel due rows", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "emoro-1" });
    await seedInvoice(db, { notionId: "emporo-1", business: "emporo" });
    await enqueue(db, "emoro-1", "TEST_INV_S811");
    await enqueueEmailOutbox(db.query, {
      business: "emporo",
      channel: "tax_invoice",
      invoiceId: "emporo-1",
      idempotencyKey: "cross-entity",
      payload: { isolatedMock: true, mockOnly: true },
    }, NOW);
    await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "quotation",
      invoiceId: "emoro-1",
      idempotencyKey: "cross-channel",
      payload: { isolatedMock: true, mockOnly: true },
    }, NOW);
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const dispatched = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "emoro-1",
      business: "emoro",
      now: due,
      transport: {
        kind: "mock",
        async send(message) {
          assert.equal(message.to, "test@example.invalid");
          assert.equal(message.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf"), true);
          assert.ok((message.attachments[0]?.content.byteLength ?? 0) > 100);
          return { ok: true, mocked: true };
        },
      },
    });
    assert.equal(dispatched.mockDelivered, true);
    assert.equal(dispatched.status, "mock_delivered");
    assert.equal(dispatched.productionSent, false);
    const leftover = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.email_outbox WHERE status = 'queued'`);
    assert.equal(leftover[0]?.n, "2");
  } finally {
    await db.close();
  }
});

test("dispatch rejects recipient or attachment swaps and wrong notionId", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "swap-1" });
    await enqueue(db, "swap-1", "TEST_INV_S812");
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const swapped = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "swap-1",
      business: "emoro",
      now: due,
      swapRecipient: "other@example.invalid",
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(swapped.reason, "immutable_payload");
    const wrong = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "missing-id",
      business: "emoro",
      now: due,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(wrong.blocked, true);
  } finally {
    await db.close();
  }
});

test("undo cancel, claim race, timeout unknown, transport throw, and half-write rollback", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "flow-1" });
    const queued = await enqueue(db, "flow-1", "TEST_INV_S801");
    const canceled = await cancelInvoiceOutbox(db.query, queued.row!.id, new Date(NOW.getTime() + 60_000));
    assert.equal(canceled.ok, true);

    await seedInvoice(db, { notionId: "flow-2" });
    await enqueue(db, "flow-2", "TEST_INV_S802");
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const [left, right] = await Promise.all([
      claimAndDispatchInvoiceOutbox({
        query: db.query,
        notionId: "flow-2",
        business: "emoro",
        now: due,
        transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
      }),
      cancelInvoiceOutbox(db.query, (await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.email_outbox WHERE invoice_id = 'flow-2'`))[0]!.id, due),
    ]);
    assert.equal(left.mockDelivered || right.ok, true);

    await seedInvoice(db, { notionId: "flow-4" });
    await enqueue(db, "flow-4", "TEST_INV_S804");
    const timeout = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-4",
      business: "emoro",
      now: due,
      transport: { kind: "mock", async send() { return { ok: false, timeout: true, error: "SMTP timeout" }; } },
    });
    assert.equal(timeout.status, "unknown");
    assert.equal(invoiceOutboxBlindRetryAllowed("unknown"), false);
    if (timeout.row) {
      const recon = reconcileInvoiceOutboxNeverFabricatesSent(timeout.row, { subject: "Tax Invoice" });
      assert.equal(recon.fabricatedSent, false);
      assert.notEqual(timeout.row.status, "sent");
    }

    await seedInvoice(db, { notionId: "flow-throw" });
    await enqueue(db, "flow-throw", "TEST_INV_S814");
    const thrown = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-throw",
      business: "emoro",
      now: due,
      transport: { kind: "mock", async send() { throw new Error("socket closed"); } },
    });
    assert.equal(thrown.status, "unknown");

    await seedInvoice(db, { notionId: "flow-5" });
    const half = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-5",
      business: "emoro",
      invoiceNumber: "TEST_INV_S805",
      recipient: "test@example.invalid",
      subject: "Tax Invoice",
      text: "Synthetic",
      attachments: await realAttachments("TEST_INV_S805"),
      now: NOW,
      failAttachmentWrite: true,
    });
    assert.equal(half.reason, "transaction_failed");
    const leftover = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.email_outbox WHERE invoice_id = 'flow-5'`);
    assert.equal(leftover[0]?.n, "0");
  } finally {
    await db.close();
  }
});

test("dispatch re-checks pending review even after enqueue", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "recheck-1" });
    await enqueue(db, "recheck-1", "TEST_INV_S806");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET review_state = 'pending_manual_review' WHERE notion_id = 'recheck-1'`);
    const blocked = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "recheck-1",
      business: "emoro",
      now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS),
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, "pending_manual_review");
    assert.equal(blocked.productionSent, false);
  } finally {
    await db.close();
  }
});
