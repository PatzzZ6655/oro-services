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
import { claimDueEmailOutbox } from "@/lib/platform/outbox/store";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { A8_TEST_MAPPING, a8TrustedExportContext, type A8TrustedExportContext } from "./a8-exported-pdf";

const NOW = new Date("2026-12-27T01:00:00.000Z");
const REVISION = "rev-live-1";

async function openA8Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

async function seedInvoice(db: Awaited<ReturnType<typeof openA8Pg>>, input: {
  notionId: string;
  invoiceNumber?: string;
  business?: "emoro" | "emporo";
  amount?: string | null;
  review?: string;
  documentStatus?: string;
}) {
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst, document_status)
     VALUES ($1, $2, $3, 'Draft', $4, $5)`,
    [
      input.notionId,
      input.business ?? "emoro",
      input.invoiceNumber ?? input.notionId,
      input.amount === undefined ? "123.45" : input.amount,
      input.documentStatus ?? "draft",
    ],
  );
  if (input.review !== "") {
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ($1, $2, 1)`,
      [input.notionId, input.review ?? "auto_mapped"],
    );
  }
}

const trustedCache = new Map<string, A8TrustedExportContext>();

async function trustedFor(invoiceNumber: string, amountExGst = "123.45") {
  const key = `${invoiceNumber}:${amountExGst}`;
  const cached = trustedCache.get(key);
  if (cached) return cached;
  const created = await a8TrustedExportContext({ invoiceNumber, amountExGst });
  trustedCache.set(key, created);
  return created;
}

async function realAttachments(invoiceNumber: string, amountExGst = "123.45") {
  const trusted = await trustedFor(invoiceNumber, amountExGst);
  return dualInvoicePdfAttachments({
    invoiceNumber,
    taxInvoicePdf: trusted.artifact.taxInvoicePdf,
    companionPdf: trusted.artifact.companionPdf,
  });
}

async function enqueue(
  db: Awaited<ReturnType<typeof openA8Pg>>,
  notionId: string,
  invoiceNumber: string,
  recipient = "test@example.invalid",
) {
  return enqueueInvoiceOutbox({
    query: db.query,
    notionId,
    business: "emoro",
    invoiceNumber,
    amountExGst: "123.45",
    recipient,
    subject: `Tax Invoice ${invoiceNumber}`,
    text: "Synthetic isolated A8 invoice.",
    attachments: await realAttachments(invoiceNumber),
    revisionId: REVISION,
    docId: A8_TEST_MAPPING.emoro.general,
    now: NOW,
  });
}


test("A8 isolated PG applies lifecycle DDL and fail-closed enqueue", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "ok-1", invoiceNumber: "TEST_INV_S801" });
    const queued = await enqueue(db, "ok-1", "TEST_INV_S801");
    assert.equal(queued.queued, true);
    assert.equal(queued.row?.status, "queued");
    const again = await enqueue(db, "ok-1", "TEST_INV_S801");
    assert.equal(again.row?.id, queued.row?.id);
    const changedRecipient = await enqueue(db, "ok-1", "TEST_INV_S801", "other@example.invalid");
    assert.equal(changedRecipient.row?.id, queued.row?.id);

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
        attachments: await realAttachments(id, amount ?? "10.00"),
        revisionId: REVISION,
        docId: A8_TEST_MAPPING.emoro.general,
        now: NOW,
      });
      assert.equal(blocked.blocked, true, id);
    }

    const realRecipient = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "ok-1",
      business: "emoro",
      invoiceNumber: "TEST_INV_S801",
      recipient: "pm@example.com",
      subject: "Tax Invoice",
      text: "Synthetic",
      attachments: await realAttachments("TEST_INV_S801"),
      revisionId: REVISION,
      docId: A8_TEST_MAPPING.emoro.general,
      now: NOW,
    });
    assert.equal(realRecipient.reason, "synthetic_recipient_required");
  } finally {
    await db.close();
  }
});

test("scoped claim ignores cross-entity and cross-channel due rows", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "emoro-1", invoiceNumber: "TEST_INV_S811" });
    await seedInvoice(db, { notionId: "emporo-1", invoiceNumber: "TEST_INV_S812", business: "emporo" });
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
    const trusted = await trustedFor("TEST_INV_S811");
    const dispatched = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "emoro-1",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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

test("global claimDueEmailOutbox never claims isolatedMock rows", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "global-1", invoiceNumber: "TEST_INV_S821" });
    await enqueue(db, "global-1", "TEST_INV_S821");
    await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "quotation",
      invoiceId: "global-prod",
      idempotencyKey: "global-prod",
      payload: { recipient: "ops@example.invalid" },
    }, NOW);
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const claimed = await claimDueEmailOutbox(db.query, { now: due, limit: 10 });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.idempotencyKey, "global-prod");
    const isolated = await db.query<{ status: string }>(
      `SELECT status FROM platform.email_outbox WHERE invoice_id = 'global-1'`,
    );
    assert.equal(isolated[0]?.status, "queued");
  } finally {
    await db.close();
  }
});

test("dispatch rejects recipient or attachment swaps and wrong notionId", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "swap-1", invoiceNumber: "TEST_INV_S812" });
    await enqueue(db, "swap-1", "TEST_INV_S812");
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const trusted = await trustedFor("TEST_INV_S812");
    const swapped = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "swap-1",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      swapRecipient: "other@example.invalid",
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(swapped.reason, "immutable_payload");
    const untrusted = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "swap-1",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      transport: { kind: "smtp" as "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(untrusted.reason, "mock_transport_required");
    const missingRevision = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "swap-1",
      business: "emoro",
      now: due,
      liveRevisionId: "",
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(missingRevision.reason, "revision_mismatch");
    const wrong = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "missing-id",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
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
    await seedInvoice(db, { notionId: "flow-1", invoiceNumber: "TEST_INV_S801" });
    const queued = await enqueue(db, "flow-1", "TEST_INV_S801");
    const canceled = await cancelInvoiceOutbox(db.query, {
      id: queued.row!.id,
      notionId: "flow-1",
      business: "emoro",
      now: new Date(NOW.getTime() + 60_000),
    });
    assert.equal(canceled.ok, true);

    await seedInvoice(db, { notionId: "flow-2", invoiceNumber: "TEST_INV_S802" });
    await enqueue(db, "flow-2", "TEST_INV_S802");
    const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
    const flow2 = await trustedFor("TEST_INV_S802");
    const [left, right] = await Promise.all([
      claimAndDispatchInvoiceOutbox({
        query: db.query,
        notionId: "flow-2",
        business: "emoro",
        now: due,
        liveRevisionId: REVISION,
        registry: flow2.registry,
        liveReader: flow2.liveReader,
        transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
      }),
      cancelInvoiceOutbox(db.query, {
        id: (await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.email_outbox WHERE invoice_id = 'flow-2'`))[0]!.id,
        notionId: "flow-2",
        business: "emoro",
        now: due,
      }),
    ]);
    assert.equal(left.mockDelivered || right.ok, true);

    await seedInvoice(db, { notionId: "flow-4", invoiceNumber: "TEST_INV_S804" });
    await enqueue(db, "flow-4", "TEST_INV_S804");
    const flow4 = await trustedFor("TEST_INV_S804");
    const timeout = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-4",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: flow4.registry,
      liveReader: flow4.liveReader,
      transport: { kind: "mock", async send() { return { ok: false, timeout: true, error: "SMTP timeout" }; } },
    });
    assert.equal(timeout.status, "unknown");
    assert.equal(invoiceOutboxBlindRetryAllowed("unknown"), false);
    if (timeout.row) {
      const recon = reconcileInvoiceOutboxNeverFabricatesSent(timeout.row, { subject: "Tax Invoice" });
      assert.equal(recon.fabricatedSent, false);
      assert.notEqual(timeout.row.status, "sent");
    }

    await seedInvoice(db, { notionId: "flow-throw", invoiceNumber: "TEST_INV_S814" });
    await enqueue(db, "flow-throw", "TEST_INV_S814");
    const flowThrow = await trustedFor("TEST_INV_S814");
    const thrown = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "flow-throw",
      business: "emoro",
      now: due,
      liveRevisionId: REVISION,
      registry: flowThrow.registry,
      liveReader: flowThrow.liveReader,
      transport: { kind: "mock", async send() { throw new Error("socket closed"); } },
    });
    assert.equal(thrown.status, "unknown");

    await seedInvoice(db, { notionId: "flow-5", invoiceNumber: "TEST_INV_S805" });
    const half = await enqueueInvoiceOutbox({
      query: db.query,
      notionId: "flow-5",
      business: "emoro",
      invoiceNumber: "TEST_INV_S805",
      amountExGst: "123.45",
      recipient: "test@example.invalid",
      subject: "Tax Invoice",
      text: "Synthetic",
      attachments: await realAttachments("TEST_INV_S805"),
      revisionId: REVISION,
      docId: A8_TEST_MAPPING.emoro.general,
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

test("dispatch re-checks pending review, amount, number, and revision even after enqueue", async () => {
  const db = await openA8Pg();
  try {
    await seedInvoice(db, { notionId: "recheck-1", invoiceNumber: "TEST_INV_S806" });
    await enqueue(db, "recheck-1", "TEST_INV_S806");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET review_state = 'pending_manual_review' WHERE notion_id = 'recheck-1'`);
    const recheck1 = await trustedFor("TEST_INV_S806");
    const blocked = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "recheck-1",
      business: "emoro",
      now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS),
      liveRevisionId: REVISION,
      registry: recheck1.registry,
      liveReader: recheck1.liveReader,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, "pending_manual_review");
    assert.equal(blocked.productionSent, false);

    await seedInvoice(db, { notionId: "recheck-2", invoiceNumber: "TEST_INV_S807" });
    await enqueue(db, "recheck-2", "TEST_INV_S807");
    await db.query(`UPDATE platform.invoices SET invoice_number = 'TEST_INV_CHANGED' WHERE notion_id = 'recheck-2'`);
    const recheck2 = await trustedFor("TEST_INV_S807");
    const numberDrift = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "recheck-2",
      business: "emoro",
      now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS),
      liveRevisionId: REVISION,
      registry: recheck2.registry,
      liveReader: recheck2.liveReader,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(numberDrift.blocked, true);
    assert.equal(numberDrift.reason, "invoice_mismatch");

    await seedInvoice(db, { notionId: "recheck-3", invoiceNumber: "TEST_INV_S808" });
    await enqueue(db, "recheck-3", "TEST_INV_S808");
    const recheck3 = await trustedFor("TEST_INV_S808");
    const revisionDrift = await claimAndDispatchInvoiceOutbox({
      query: db.query,
      notionId: "recheck-3",
      business: "emoro",
      now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS),
      liveRevisionId: "rev-changed",
      registry: recheck3.registry,
      liveReader: recheck3.liveReader,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(revisionDrift.blocked, true);
    assert.equal(revisionDrift.reason, "revision_mismatch");
  } finally {
    await db.close();
  }
});

test("inactive Sent invoices with mapped review and verified amount are rejected", async () => {
  const db = await openA8Pg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst, inactive)
       VALUES ('inactive-1', 'emoro', 'TEST_INV_S830', 'Sent', '123.45', true)`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('inactive-1', 'auto_mapped', 1)`,
    );
    const blocked = await enqueue(db, "inactive-1", "TEST_INV_S830");
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, "non_sendable_status");
  } finally {
    await db.close();
  }
});

test("cancelInvoiceOutbox cannot cancel an ordinary non-mock outbox row", async () => {
  const db = await openA8Pg();
  try {
    await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "tax_invoice",
      invoiceId: "ordinary-1",
      idempotencyKey: "ordinary-non-mock",
      payload: { recipient: "ops@example.invalid" },
    }, NOW);
    const ordinary = await db.query<{ id: string; status: string }>(
      `SELECT id::text AS id, status FROM platform.email_outbox WHERE idempotency_key = 'ordinary-non-mock'`,
    );
    const canceled = await cancelInvoiceOutbox(db.query, {
      id: ordinary[0]!.id,
      notionId: "ordinary-1",
      business: "emoro",
      now: NOW,
    });
    assert.equal(canceled.ok, false);
    const stored = await db.query<{ status: string }>(
      `SELECT status FROM platform.email_outbox WHERE idempotency_key = 'ordinary-non-mock'`,
    );
    assert.equal(stored[0]?.status, "queued");
  } finally {
    await db.close();
  }
});
