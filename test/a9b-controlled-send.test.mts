import assert from "node:assert/strict";
import test from "node:test";
import {
  A9B_MAX_REAL_SEND_ATTEMPTS,
  a9bDeterministicMessageId,
  cancelA9BControlledSend,
  dispatchA9BControlledSend,
  enqueueA9BControlledSend,
  invoiceA9BControlledSendEnabled,
  reconcileUnknownOutbox,
  resetA9BRunScopedSendAttempts,
  wrapA9BHardLockedTransport,
  type A9BMailTransport,
} from "@/lib/platform/billing/a9b-controlled-send";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";

const ENABLED = {
  INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true",
  INVOICE_A9B_ALLOWED_RECIPIENT: "zhuyubskl@gmail.com",
};

async function openA9Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

function mockTransport(impl?: A9BMailTransport["send"]): A9BMailTransport & { calls: number } {
  const transport = {
    calls: 0,
    async send(message: Parameters<A9BMailTransport["send"]>[0]) {
      transport.calls += 1;
      if (impl) return impl(message);
      return { ok: true as const, messageId: message.headers?.["Message-ID"] };
    },
  };
  return transport;
}

async function enqueueOne(db: Awaited<ReturnType<typeof openA9Pg>>, invoiceId: string, now: Date) {
  return enqueueA9BControlledSend({
    query: db.query,
    env: ENABLED,
    business: "emoro",
    invoiceId,
    invoiceNumber: `TEST_INV_${invoiceId}`,
    recipient: "zhuyubskl@gmail.com",
    subject: "[A9-TEST] Synthetic invoice",
    text: "Synthetic A9 test body.",
    isSyntheticTest: true,
    jobMarker: "synthetic-a9-test",
    now,
  });
}

test("A9B controlled send stays default OFF unless the flag is exactly true", async () => {
  resetA9BRunScopedSendAttempts();
  assert.equal(invoiceA9BControlledSendEnabled({}), false);
  assert.equal(invoiceA9BControlledSendEnabled({ INVOICE_A9B_CONTROLLED_SEND_ENABLED: "1" }), false);
  assert.equal(invoiceA9BControlledSendEnabled({ INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true" }), true);
  const db = await openA9Pg();
  try {
    const queued = await enqueueA9BControlledSend({
      query: db.query,
      env: {},
      business: "emoro",
      invoiceId: "off-1",
      invoiceNumber: "TEST_INV_OFF",
      recipient: "zhuyubskl@gmail.com",
      subject: "[A9-TEST] Synthetic invoice",
      text: "Synthetic A9 test body.",
      isSyntheticTest: true,
    });
    assert.equal(queued.reason, "controlled_send_off");
    const transport = mockTransport();
    const dispatched = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: "00000000-0000-0000-0000-000000000001",
      transport,
      env: {},
    });
    assert.equal(dispatched.reason, "controlled_send_off");
    assert.equal(transport.calls, 0);
  } finally {
    await db.close();
  }
});

test("final transport lock rejects extra recipients, CC, BCC, Reply-To, and non-allowlisted addresses", async () => {
  resetA9BRunScopedSendAttempts();
  const inner = mockTransport();
  const locked = wrapA9BHardLockedTransport(inner, ENABLED);
  assert.equal((await locked.send({
    to: ["zhuyubskl@gmail.com", "zhuyubskl@hotmail.com"],
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    cc: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    bcc: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    replyTo: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal((await locked.send({
    to: "customer@example.com",
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@hotmail.com",
    subject: "[A9-TEST] x",
    text: "x",
  })).ok, false);
  assert.equal(inner.calls, 0);
  const allowed = await locked.send({
    from: "pat.z@orosvc.com",
    to: "zhuyubskl@gmail.com",
    subject: "[A9-TEST] x",
    text: "x",
  });
  assert.equal(allowed.ok, true);
  assert.equal(inner.calls, 1);
});

test("synthetic-only guard rejects missing markers and real customer data", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const missing = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      business: "emoro",
      invoiceId: "syn-1",
      invoiceNumber: "TEST_INV_SYN",
      recipient: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      text: "Synthetic A9 test body.",
      isSyntheticTest: true,
    });
    assert.equal(missing.reason, "synthetic_subject_required");
    const real = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      business: "emoro",
      invoiceId: "syn-2",
      invoiceNumber: "EMB_INV_0208",
      recipient: "zhuyubskl@gmail.com",
      subject: "[A9-TEST] Northside Agency",
      text: "Please pay the property manager.",
      isSyntheticTest: true,
    });
    assert.equal(real.ok, false);
  } finally {
    await db.close();
  }
});

test("timeout becomes unknown, confirmed reconcile marks sent, unconfirmed stays unknown with zero resend", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T01:00:00.000Z");
    const queued = await enqueueOne(db, "unk-1", queuedAt);
    assert.equal(queued.ok, true);
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const timeoutTransport = mockTransport(async () => ({ ok: false, timeout: true, error: "smtp timeout" }));
    const timedOut = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      transport: timeoutTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(timedOut.status, "unknown");
    assert.equal(timeoutTransport.calls, 1);
    const messageId = a9bDeterministicMessageId(queued.row!.id, 1);
    assert.equal(timedOut.messageId, messageId);
    assert.equal(timedOut.row?.smtpMessageId, messageId);

    const retry = mockTransport();
    const blockedRetry = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      transport: retry,
      env: ENABLED,
      now: due,
    });
    assert.equal(blockedRetry.reason, "blind_retry_forbidden");
    assert.equal(retry.calls, 0);

    const unconfirmed = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      proof: { findByMessageId: async () => null },
    });
    assert.equal(unconfirmed.status, "unknown");
    assert.equal(unconfirmed.reason, "manual_reconcile_required");
    assert.equal(retry.calls, 0);

    const confirmed = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      proof: { findByMessageId: async (id) => (id === messageId ? { messageId: id } : null) },
    });
    assert.equal(confirmed.status, "sent");
    assert.equal(confirmed.row?.payload.proofReference, messageId);
  } finally {
    await db.close();
  }
});

test("concurrent claim sends once, cancel in the undo window sends zero times, and a 5th attempt is rejected", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T02:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);

    const concurrent = await enqueueOne(db, "con-1", queuedAt);
    const transport = mockTransport();
    const [first, second] = await Promise.all([
      dispatchA9BControlledSend({ query: db.query, outboxId: concurrent.row!.id, transport, env: ENABLED, now: due }),
      dispatchA9BControlledSend({ query: db.query, outboxId: concurrent.row!.id, transport, env: ENABLED, now: due }),
    ]);
    const sentCount = [first, second].filter((item) => item.status === "sent").length;
    assert.equal(sentCount, 1);
    assert.equal(transport.calls, 1);

    const cancelable = await enqueueOne(db, "can-1", queuedAt);
    const canceled = await cancelA9BControlledSend({
      query: db.query,
      outboxId: cancelable.row!.id,
      now: new Date(queuedAt.getTime() + 60_000),
    });
    assert.equal(canceled.status, "canceled");
    const cancelTransport = mockTransport();
    const afterCancel = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: cancelable.row!.id,
      transport: cancelTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(afterCancel.status, "canceled");
    assert.equal(cancelTransport.calls, 0);

    resetA9BRunScopedSendAttempts();
  } finally {
    await db.close();
  }

  const capDb = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T03:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const capTransport = mockTransport();
    for (let index = 0; index < A9B_MAX_REAL_SEND_ATTEMPTS; index += 1) {
      const row = await enqueueOne(capDb, `cap-${index}`, queuedAt);
      const sent = await dispatchA9BControlledSend({
        query: capDb.query,
        outboxId: row.row!.id,
        transport: capTransport,
        env: ENABLED,
        now: due,
      });
      assert.equal(sent.status, "sent");
    }
    const fifth = await enqueueOne(capDb, "cap-5", queuedAt);
    const rejected = await dispatchA9BControlledSend({
      query: capDb.query,
      outboxId: fifth.row!.id,
      transport: capTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(rejected.reason, "real_send_cap_exceeded");
    assert.equal(capTransport.calls, 4);
  } finally {
    await capDb.close();
  }
});
