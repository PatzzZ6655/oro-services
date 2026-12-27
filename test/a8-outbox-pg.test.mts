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
import { claimDueEmailOutbox } from "@/lib/platform/outbox/store";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";

const NOW = new Date("2026-12-27T01:00:00.000Z");

async function seedInvoice(db: Awaited<ReturnType<typeof openIsolatedPg>>, input: {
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

function attachments() {
  return dualInvoicePdfAttachments({
    invoiceNumber: "TEST_INV_S801",
    taxInvoicePdf: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
    companionPdf: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32]),
  }).map((item) => ({ filename: item.filename, contentType: item.contentType, bytes: item.content.byteLength }));
}

test("A8 isolated PG applies lifecycle DDL and fail-closed enqueue", async () => {
  const db = await openIsolatedPg();
  try {
    const tables = await db.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relname IN ('email_outbox', 'invoice_lifecycle_review', 'schema_migrations')`,
    );
    assert.ok(tables.length >= 2);
    await seedInvoice(db, { notionId: "ok-1" });
    const queued = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "ok-1",
      business: "emoro",
      invoiceNumber: "TEST_INV_S801",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    assert.equal(queued.queued, true);
    assert.equal(queued.row?.status, "queued");

    const again = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "ok-1",
      business: "emoro",
      invoiceNumber: "TEST_INV_S801",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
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
        attachments: attachments(),
        now: NOW,
      });
      assert.equal(blocked.blocked, true, id);
    }

    const missing = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "missing-row",
      business: "emoro",
      invoiceNumber: "missing-row",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    assert.equal(missing.reason, "missing_row");
  } finally {
    await db.close();
  }
});

test("undo cancel, claim race, mock dispatch, timeout unknown, and half-write rollback", async () => {
  const db = await openIsolatedPg();
  try {
    await seedInvoice(db, { notionId: "flow-1" });
    const queued = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-1",
      business: "emoro",
      invoiceNumber: "TEST_INV_S801",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    assert.ok(queued.row);
    const canceled = await cancelInvoiceOutbox(db.query, queued.row!.id, new Date(NOW.getTime() + 60_000));
    assert.equal(canceled.ok, true);
    if (canceled.ok) assert.equal(canceled.row.status, "canceled");

    await seedInvoice(db, { notionId: "flow-2" });
    const second = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-2",
      business: "emoro",
      invoiceNumber: "TEST_INV_S802",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const [left, right] = await Promise.all([
      claimDueEmailOutbox(db.query, { now: due, limit: 1, claimToken: "claim-a" }),
      claimDueEmailOutbox(db.query, { now: due, limit: 1, claimToken: "claim-b" }),
    ]);
    assert.equal(left.length + right.length, 1);

    await seedInvoice(db, { notionId: "flow-3" });
    const third = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-3",
      business: "emoro",
      invoiceNumber: "TEST_INV_S803",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    const mock = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-3",
      business: "emoro",
      now: due,
      transport: {
        kind: "mock",
        async send(message) {
          assert.equal(message.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf"), true);
          assert.equal(message.attachments[1]?.filename.endsWith("_Work-Summary.pdf"), true);
          assert.equal(Boolean(message.headers["X-ORO-Outbox-Ref"]), true);
          return { ok: true, mocked: true };
        },
      },
      message: {
        to: "test@example.invalid",
        subject: "Tax Invoice",
        text: "Synthetic",
        attachments: dualInvoicePdfAttachments({
          invoiceNumber: "TEST_INV_S803",
          taxInvoicePdf: Uint8Array.from([0x25, 0x50, 0x44, 0x46]),
          companionPdf: Uint8Array.from([0x25, 0x50, 0x44, 0x46]),
        }),
      },
    });
    assert.equal(mock.mockDelivered, true);
    assert.equal(mock.productionSent, false);
    assert.notEqual(mock.status, "sent");

    await seedInvoice(db, { notionId: "flow-4" });
    await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-4",
      business: "emoro",
      invoiceNumber: "TEST_INV_S804",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    const timeout = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-4",
      business: "emoro",
      now: due,
      transport: {
        kind: "mock",
        async send() {
          return { ok: false, timeout: true, error: "SMTP timeout" };
        },
      },
      message: {
        to: "test@example.invalid",
        subject: "Tax Invoice",
        text: "Synthetic",
        attachments: [],
      },
    });
    assert.equal(timeout.status, "unknown");
    assert.equal(invoiceOutboxBlindRetryAllowed("unknown"), false);
    if (timeout.row) {
      const recon = reconcileInvoiceOutboxNeverFabricatesSent(timeout.row, { subject: "Tax Invoice" });
      assert.equal(recon.matched, false);
      assert.equal(recon.fabricatedSent, false);
      assert.notEqual(timeout.row.status, "sent");
    }

    await seedInvoice(db, { notionId: "flow-5" });
    const half = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-5",
      business: "emoro",
      invoiceNumber: "TEST_INV_S805",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
      failAttachmentWrite: true,
    });
    assert.equal(half.reason, "transaction_failed");
    const leftover = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.email_outbox WHERE invoice_id = 'flow-5'`,
    );
    assert.equal(leftover[0]?.n, "0");
    void second;
    void third;
  } finally {
    await db.close();
  }
});

test("dispatch re-checks pending review even after enqueue", async () => {
  const db = await openIsolatedPg();
  try {
    await seedInvoice(db, { notionId: "recheck-1" });
    await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "recheck-1",
      business: "emoro",
      invoiceNumber: "TEST_INV_S806",
      recipient: "test@example.invalid",
      attachments: attachments(),
      now: NOW,
    });
    await db.query(`UPDATE platform.invoice_lifecycle_review SET review_state = 'pending_manual_review' WHERE notion_id = 'recheck-1'`);
    const blocked = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "recheck-1",
      business: "emoro",
      now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS),
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
      message: { to: "test@example.invalid", subject: "x", text: "y", attachments: [] },
    });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, "pending_manual_review");
    assert.equal(blocked.productionSent, false);
  } finally {
    await db.close();
  }
});
