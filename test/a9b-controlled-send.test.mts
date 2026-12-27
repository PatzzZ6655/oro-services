import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import {
  A9B_MAX_REAL_SEND_ATTEMPTS,
  a9bBoundBody,
  a9bBoundSubject,
  a9bDeterministicMessageId,
  cancelA9BControlledSend,
  dispatchA9BControlledSend,
  enqueueA9BControlledSend,
  invoiceA9BControlledSendEnabled,
  reconcileUnknownOutbox,
  resetA9BRunScopedSendAttempts,
  wrapA9BHardLockedTransport,
  type A9BMailTransport,
  type A9BTrustedSyntheticInvoice,
} from "@/lib/platform/billing/a9b-controlled-send";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";
import type { A9RevisionBoundExport } from "@/lib/platform/invoices/a9-revision-bound-export";
import { issueA9RegisteredSyntheticFixture } from "@/lib/platform/billing/a9b-controlled-send";
import { A9_V4_COPY_MAPPING } from "@/lib/platform/invoices/a9-v4-copy-registry";
import { A9_COMPANION_SOURCES } from "@/lib/platform/invoices/a9-companion-source";
import type { A9TrustedRevisionBoundExport } from "@/lib/platform/invoices/a9-trusted-artifact";
import { claimDueEmailOutbox } from "@/lib/platform/outbox/store";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";

const ENABLED = {
  INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true",
  INVOICE_A9B_ALLOWED_RECIPIENT: "zhuyubskl@gmail.com",
};
const TEST_RUN = "a9b-run-1";

async function openA9Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

function mockTransport(impl?: A9BMailTransport["send"]): A9BMailTransport & { calls: number; last?: Parameters<A9BMailTransport["send"]>[0] } {
  const transport = {
    calls: 0,
    last: undefined as Parameters<A9BMailTransport["send"]>[0] | undefined,
    async send(message: Parameters<A9BMailTransport["send"]>[0]) {
      transport.calls += 1;
      transport.last = message;
      if (impl) return impl(message);
      return { ok: true as const, messageId: message.headers?.["Message-ID"] };
    },
  };
  return transport;
}

async function artifactFor(invoiceNumber: string): Promise<A9TrustedRevisionBoundExport> {
  return issueA9RegisteredSyntheticFixture(await unbrandedArtifactFor(invoiceNumber));
}

async function unbrandedArtifactFor(invoiceNumber: string): Promise<A9RevisionBoundExport> {
  const rendered = await renderNativeV4InvoicePdf({
    business: "emoro",
    kind: "general",
    customerName: "Synthetic Customer",
    address: "1 Test Street",
    invoiceNumber,
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  });
  return {
    liveRevisionId: "rev-live-1",
    version: "17",
    modifiedTime: "2026-12-27T01:00:00.000Z",
    pdfSha256: sha256PdfBytes(rendered.taxInvoicePdf),
    companionSha256: sha256PdfBytes(rendered.companionPdf),
    business: "emoro",
    kind: "general",
    invoiceNumber,
    amountExGstCents: 12345,
    amountIncGstCents: 13580,
    docId: A9_V4_COPY_MAPPING.emoro.general,
    parentFolderId: "1Y8tI_Hujt_uvMTOKcijVBT5rmbP09P1G",
    taxInvoicePdf: rendered.taxInvoicePdf,
    companionPdf: rendered.companionPdf,
    pdfBytes: rendered.taxInvoicePdf,
    companionSource: A9_COMPANION_SOURCES.emoro.general,
    artifactProvenance: "test_fixture",
  };
}

function invoiceFor(invoiceId: string, invoiceNumber: string): A9BTrustedSyntheticInvoice {
  return {
    invoiceId,
    invoiceNumber,
    business: "emoro",
    amountExGstCents: 12345,
    amountIncGstCents: 13580,
    jobMarker: "synthetic-a9-test",
    isSyntheticTest: true,
  };
}

function scopeFor(invoiceId: string) {
  return { business: "emoro" as const, invoiceId, testRunId: TEST_RUN };
}

async function enqueueOne(db: Awaited<ReturnType<typeof openA9Pg>>, invoiceId: string, now: Date) {
  const invoiceNumber = `TEST_INV_${invoiceId}`;
  return enqueueA9BControlledSend({
    query: db.query,
    env: ENABLED,
    artifact: await artifactFor(invoiceNumber),
    invoice: invoiceFor(invoiceId, invoiceNumber),
    recipient: "zhuyubskl@gmail.com",
    testRunId: TEST_RUN,
    now,
  });
}

function dummyAttachments(invoiceNumber: string) {
  const tax = Buffer.from("%PDF-1.4 tax");
  const companion = Buffer.from("%PDF-1.4 companion");
  return [
    { filename: `${invoiceNumber}_Tax-Invoice.pdf`, contentType: "application/pdf" as const, content: tax, sha256: sha256PdfBytes(tax) },
    { filename: `${invoiceNumber}_Work-Summary.pdf`, contentType: "application/pdf" as const, content: companion, sha256: sha256PdfBytes(companion) },
  ] as const;
}

test("A9B controlled send stays default OFF unless the flag is exactly true", async () => {
  resetA9BRunScopedSendAttempts();
  assert.equal(invoiceA9BControlledSendEnabled({}), false);
  assert.equal(invoiceA9BControlledSendEnabled({ INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true" }), true);
  const db = await openA9Pg();
  try {
    const queued = await enqueueA9BControlledSend({
      query: db.query,
      env: {},
      artifact: await artifactFor("TEST_INV_OFF"),
      invoice: invoiceFor("off-1", "TEST_INV_OFF"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
    });
    assert.equal(queued.reason, "controlled_send_off");
    const transport = mockTransport();
    const dispatched = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: "00000000-0000-0000-0000-000000000001",
      scope: scopeFor("off-1"),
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
  const attachments = dummyAttachments("TEST_INV_LOCK");
  assert.equal((await locked.send({
    to: ["zhuyubskl@gmail.com", "zhuyubskl@hotmail.com"],
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    cc: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    bcc: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  })).ok, false);
  assert.equal((await locked.send({
    to: "zhuyubskl@gmail.com",
    replyTo: "other@example.invalid",
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  })).ok, false);
  assert.equal((await locked.send({
    to: "customer@example.com",
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  })).ok, false);
  assert.equal(inner.calls, 0);
  const allowed = await locked.send({
    from: "pat.z@orosvc.com",
    to: "zhuyubskl@gmail.com",
    subject: "[A9-TEST] x",
    text: "x",
    attachments,
  });
  assert.equal(allowed.ok, true);
  assert.equal(inner.calls, 1);
});

test("enqueue consumes the trusted artifact, stores no PDF base64, and dispatch delivers exact dual-PDF hashes", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T01:00:00.000Z");
    const artifact = await artifactFor("TEST_INV_dual");
    const queued = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact,
      invoice: invoiceFor("dual-1", "TEST_INV_dual"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
      now: queuedAt,
    });
    assert.equal(queued.ok, true);
    const payload = JSON.stringify(queued.row?.payload ?? {});
    assert.equal(payload.includes("contentBase64"), false);
    assert.equal(payload.includes("%PDF"), false);
    assert.equal(queued.row?.payload.a9bControlledTest, true);
    assert.equal(queued.row?.payload.isolatedMock, true);
    const mutated = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact,
      invoice: invoiceFor("dual-2", "TEST_INV_dual"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
      subject: "[A9-TEST] mutated",
    });
    assert.equal(mutated.reason, "caller_mutated_payload");

    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const transport = mockTransport();
    const sent = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("dual-1"),
      transport,
      env: ENABLED,
      now: due,
    });
    assert.equal(sent.status, "sent");
    assert.equal(transport.calls, 1);
    assert.equal(transport.last?.attachments.length, 2);
    assert.equal(transport.last?.attachments[0]?.filename.endsWith("_Tax-Invoice.pdf"), true);
    assert.equal(sha256PdfBytes(transport.last!.attachments[0]!.content), artifact.pdfSha256);
    assert.equal(sha256PdfBytes(transport.last!.attachments[1]!.content), artifact.companionSha256);
    assert.equal(transport.last?.subject, a9bBoundSubject("TEST_INV_dual"));
    assert.equal(transport.last?.text, a9bBoundBody("TEST_INV_dual"));
  } finally {
    await db.close();
  }
});

test("tampered attachment bytes fail closed with zero sends", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T01:30:00.000Z");
    const queued = await enqueueOne(db, "tamper-1", queuedAt);
    const taxPath = String(queued.row?.payload.taxInvoicePath ?? "");
    await writeFile(taxPath, Buffer.from("%PDF-1.4 tampered"));
    const transport = mockTransport();
    const dispatched = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("tamper-1"),
      transport,
      env: ENABLED,
      now: new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS),
    });
    assert.equal(dispatched.reason, "attachment_hash_mismatch");
    assert.equal(transport.calls, 0);
  } finally {
    await db.close();
  }
});

test("timeout becomes unknown, confirmed reconcile marks sent, unconfirmed stays unknown with zero resend", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T02:00:00.000Z");
    const queued = await enqueueOne(db, "unk-1", queuedAt);
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const timeoutTransport = mockTransport(async () => ({ ok: false, timeout: true, error: "smtp timeout" }));
    const timedOut = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("unk-1"),
      transport: timeoutTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(timedOut.status, "unknown");
    const messageId = a9bDeterministicMessageId(queued.row!.id, 1);
    const retry = mockTransport();
    const blockedRetry = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("unk-1"),
      transport: retry,
      env: ENABLED,
      now: due,
    });
    assert.equal(blockedRetry.reason, "blind_retry_forbidden");
    assert.equal(retry.calls, 0);
    const unconfirmed = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("unk-1"),
      proof: { findByMessageId: async () => null },
    });
    assert.equal(unconfirmed.status, "unknown");
    const confirmed = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("unk-1"),
      proof: { findByMessageId: async (id) => (id === messageId ? { messageId: id } : null) },
    });
    assert.equal(confirmed.status, "sent");
  } finally {
    await db.close();
  }
});

test("global worker skips A9B rows and claim/cancel/reconcile reject ordinary outbox rows", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T03:00:00.000Z");
    const a9b = await enqueueOne(db, "scope-1", queuedAt);
    await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "quotation",
      invoiceId: "ordinary-1",
      idempotencyKey: "ordinary-1",
      payload: { recipient: "ops@example.invalid" },
    }, queuedAt);
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const claimed = await claimDueEmailOutbox(db.query, { now: due, limit: 10 });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.idempotencyKey, "ordinary-1");
    const leftover = await db.query<{ status: string }>(
      `SELECT status FROM platform.email_outbox WHERE invoice_id = 'scope-1'`,
    );
    assert.equal(leftover[0]?.status, "queued");

    const ordinary = await db.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.email_outbox WHERE invoice_id = 'ordinary-1'`,
    );
    const ordinaryId = ordinary[0]!.id;
    const cancelOrdinary = await cancelA9BControlledSend({
      query: db.query,
      outboxId: ordinaryId,
      scope: { business: "emoro", invoiceId: "ordinary-1", testRunId: TEST_RUN, channel: "quotation" },
    });
    assert.equal(cancelOrdinary.reason, "not_a9b_row");
    const dispatchOrdinary = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: ordinaryId,
      scope: { business: "emoro", invoiceId: "ordinary-1", testRunId: TEST_RUN, channel: "quotation" },
      transport: mockTransport(),
      env: ENABLED,
      now: due,
    });
    assert.equal(dispatchOrdinary.reason, "not_a9b_row");
    const reconcileOrdinary = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: ordinaryId,
      scope: { business: "emoro", invoiceId: "ordinary-1", testRunId: TEST_RUN, channel: "quotation" },
      proof: { findByMessageId: async () => ({ messageId: "x" }) },
    });
    assert.equal(reconcileOrdinary.reason, "not_a9b_row");
    assert.equal(a9b.ok, true);
  } finally {
    await db.close();
  }
});

test("concurrent claim sends once, cancel in the undo window sends zero times, and a 5th attempt is rejected", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T04:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const concurrent = await enqueueOne(db, "con-1", queuedAt);
    const transport = mockTransport();
    const [first, second] = await Promise.all([
      dispatchA9BControlledSend({ query: db.query, outboxId: concurrent.row!.id, scope: scopeFor("con-1"), transport, env: ENABLED, now: due }),
      dispatchA9BControlledSend({ query: db.query, outboxId: concurrent.row!.id, scope: scopeFor("con-1"), transport, env: ENABLED, now: due }),
    ]);
    assert.equal([first, second].filter((item) => item.status === "sent").length, 1);
    assert.equal(transport.calls, 1);

    const cancelable = await enqueueOne(db, "can-1", queuedAt);
    const canceled = await cancelA9BControlledSend({
      query: db.query,
      outboxId: cancelable.row!.id,
      scope: scopeFor("can-1"),
      now: new Date(queuedAt.getTime() + 60_000),
    });
    assert.equal(canceled.status, "canceled");
    const cancelTransport = mockTransport();
    const afterCancel = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: cancelable.row!.id,
      scope: scopeFor("can-1"),
      transport: cancelTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(afterCancel.status, "canceled");
    assert.equal(cancelTransport.calls, 0);
  } finally {
    await db.close();
  }

  const capDb = await openA9Pg();
  try {
    resetA9BRunScopedSendAttempts();
    const queuedAt = new Date("2026-12-27T05:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const capTransport = mockTransport();
    for (let index = 0; index < A9B_MAX_REAL_SEND_ATTEMPTS; index += 1) {
      const row = await enqueueOne(capDb, `cap-${index}`, queuedAt);
      const sent = await dispatchA9BControlledSend({
        query: capDb.query,
        outboxId: row.row!.id,
        scope: scopeFor(`cap-${index}`),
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
      scope: scopeFor("cap-5"),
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

test("arbitrary caller-constructed artifacts, SYNTH invoice numbers, and traversal temp paths fail closed", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const unbranded = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: await unbrandedArtifactFor("TEST_INV_FORGE"),
      invoice: invoiceFor("forge-1", "TEST_INV_FORGE"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
    });
    assert.equal(unbranded.reason, "trusted_artifact_required");

    const synth = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: await artifactFor("SYNTH-EMB-GEN-001"),
      invoice: invoiceFor("synth-1", "SYNTH-EMB-GEN-001"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
      now: new Date("2026-12-27T06:00:00.000Z"),
    });
    assert.equal(synth.ok, true);
    const fixture = await artifactFor("TEST_INV_REAL");
    assert.equal(fixture.artifactProvenance, "test_fixture");
    const realEnqueue = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: fixture,
      invoice: invoiceFor("real-1", "TEST_INV_REAL"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
      transportMode: "real",
    });
    assert.equal(realEnqueue.reason, "fixture_artifact_forbidden_for_real_send");
    const isolated = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: fixture,
      invoice: invoiceFor("mock-1", "TEST_INV_REAL"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: TEST_RUN,
      transportMode: "isolated_mock",
      now: new Date("2026-12-27T06:05:00.000Z"),
    });
    assert.equal(isolated.ok, true);
    const realDispatch = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: isolated.row!.id,
      scope: scopeFor("mock-1"),
      transport: mockTransport(),
      env: ENABLED,
      now: new Date("2026-12-27T06:20:00.000Z"),
      transportMode: "real",
    });
    assert.equal(realDispatch.reason, "fixture_artifact_forbidden_for_real_send");

    const queued = await enqueueOne(db, "path-1", new Date("2026-12-27T06:10:00.000Z"));
    await db.query(
      `UPDATE platform.email_outbox SET payload = payload || $2::jsonb WHERE id = $1::uuid`,
      [queued.row!.id, JSON.stringify({ taxInvoicePath: "/tmp/oro-a9b/../escape.pdf", taxInvoiceFilename: "../escape.pdf" })],
    );
    const transport = mockTransport();
    const traversed = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("path-1"),
      transport,
      env: ENABLED,
      now: new Date("2026-12-27T06:20:00.000Z"),
    });
    assert.equal(traversed.reason, "attachment_path_rejected");
    assert.equal(transport.calls, 0);
  } finally {
    await db.close();
  }
});
