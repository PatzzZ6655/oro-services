import assert from "node:assert/strict";
import test from "node:test";
import {
  a9bBoundSubject,
  a9bCompanyFromHeader,
  authorizeA9BResend,
  dispatchA9BControlledSend,
  enqueueA9BControlledSend,
  inspectStrandedA9BSending,
  reconcileUnknownOutbox,
  resetA9BRunScopedSendAttempts,
  setA9BRevisionConsumeTestHook,
  type A9BMailTransport,
  type A9BTrustedSyntheticInvoice,
} from "@/lib/platform/billing/a9b-controlled-send";
import { issueA9RegisteredSyntheticFixture } from "@/lib/platform/billing/a9b-controlled-send";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";
import type { A9TrustedRevisionBoundExport } from "@/lib/platform/invoices/a9-trusted-artifact";
import { A9_V4_COPY_MAPPING } from "@/lib/platform/invoices/a9-v4-copy-registry";
import { A9_COMPANION_SOURCES } from "@/lib/platform/invoices/a9-companion-source";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import type { GmailMetadataMessage, GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import type { Query } from "@/lib/jobs/queries";
import { openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";

const ENABLED = {
  INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true",
  INVOICE_A9B_ALLOWED_RECIPIENT: "zhuyubskl@gmail.com",
};
const GMAIL_GATES = {
  ...ENABLED,
  INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_ENABLED: "true",
  INVOICE_A9B_GMAIL_HEADER_PROBE_PASSED: "true",
  INVOICE_A9B_GMAIL_RECONCILE_MODE: "gmail_metadata_bounded",
  INVOICE_A9B_GMAIL_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_A9B_GMAIL_MAILBOX: "pat.z@orosvc.com",
};

async function openA9Pg() {
  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  await applyA8MockOutboxFixture(db);
  return db;
}

async function artifactFor(invoiceNumber: string, liveRevisionId = "rev-live-1"): Promise<A9TrustedRevisionBoundExport> {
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
  return issueA9RegisteredSyntheticFixture({
    liveRevisionId,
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
  });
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

function scopeFor(invoiceId: string, testRunId = "run-a") {
  return { business: "emoro" as const, invoiceId, testRunId };
}

async function enqueueOne(
  db: Awaited<ReturnType<typeof openA9Pg>>,
  invoiceId: string,
  now: Date,
  testRunId = "run-a",
  transportKind?: "smtp_465" | "gmail_api_https",
) {
  const invoiceNumber = `TEST_INV_${invoiceId}`;
  return enqueueA9BControlledSend({
    query: db.query,
    env: ENABLED,
    artifact: await artifactFor(invoiceNumber),
    invoice: invoiceFor(invoiceId, invoiceNumber),
    recipient: "zhuyubskl@gmail.com",
    testRunId,
    now,
    transportKind,
  });
}

function mockTransport(
  impl?: A9BMailTransport["send"],
  kind: "smtp_465" | "gmail_api_https" = "smtp_465",
): A9BMailTransport & { calls: number } {
  const transport = {
    kind,
    calls: 0,
    async send(message: Parameters<A9BMailTransport["send"]>[0]) {
      transport.calls += 1;
      if (impl) return impl(message);
      if (kind === "gmail_api_https") {
        return { ok: true as const, providerMessageId: "gmail-res-1", deliveredRfcMessageId: "<rewritten@mail.gmail.com>" };
      }
      return { ok: true as const, messageId: message.headers?.["Message-ID"] };
    },
  };
  return transport;
}

function gmailClient(row: {
  id: string;
  ref: string;
  from: string;
  to: string;
  subject: string;
  claimedAt: string;
}): GmailReconcileClient {
  const message: GmailMetadataMessage = {
    id: row.id,
    labelIds: ["SENT"],
    internalDate: String(Date.parse(row.claimedAt)),
    payload: {
      headers: [
        { name: "From", value: row.from },
        { name: "To", value: row.to },
        { name: "Subject", value: row.subject },
        { name: "Message-ID", value: "<rewritten@mail.gmail.com>" },
        { name: EMAIL_OUTBOX_REF_HEADER, value: row.ref },
      ],
    },
  };
  return {
    async getProfile() {
      return { emailAddress: "pat.z@orosvc.com" };
    },
    async listMessages() {
      return { messages: [{ id: row.id }] };
    },
    async getMessage() {
      return message;
    },
  };
}

test("logical send key blocks duplicate enqueue across testRunId, random keys, and transport switches", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const now = new Date("2026-12-27T07:00:00.000Z");
    const first = await enqueueOne(db, "dup-1", now, "run-a", "smtp_465");
    assert.equal(first.ok, true);
    const second = await enqueueOne(db, "dup-1", now, "run-b", "gmail_api_https");
    assert.equal(second.ok, false);
    assert.equal(second.reason, "logical_send_exists");
    const rows = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_outbox WHERE invoice_id = 'dup-1'`);
    assert.equal(rows[0]?.n, 1);
  } finally {
    await db.close();
  }
});

test("concurrent enqueue race keeps a single active logical send", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const now = new Date("2026-12-27T07:10:00.000Z");
    const invoiceNumber = "TEST_INV_race-1";
    const artifact = await artifactFor(invoiceNumber);
    const invoice = invoiceFor("race-1", invoiceNumber);
    const [first, second] = await Promise.all([
      enqueueA9BControlledSend({
        query: db.query, env: ENABLED, artifact, invoice, recipient: "zhuyubskl@gmail.com", testRunId: "race-a", now,
      }),
      enqueueA9BControlledSend({
        query: db.query, env: ENABLED, artifact, invoice, recipient: "zhuyubskl@gmail.com", testRunId: "race-b", now,
      }),
    ]);
    assert.equal([first, second].filter((item) => item.ok).length, 1);
    const rows = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_outbox WHERE invoice_id = 'race-1'`);
    assert.equal(rows[0]?.n, 1);
  } finally {
    await db.close();
  }
});

test("Gmail API send persists provider id separately and timeout without id stays unknown", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T08:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "gmail-ok", queuedAt, "run-a", "gmail_api_https");
    const transport = mockTransport(undefined, "gmail_api_https");
    const sent = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("gmail-ok"),
      transport,
      env: ENABLED,
      now: due,
    });
    assert.equal(sent.status, "sent");
    assert.equal(sent.row?.providerMessageId, "gmail-res-1");
    assert.equal(sent.row?.deliveredRfcMessageId, "<rewritten@mail.gmail.com>");
    assert.equal(sent.row?.reconciliationRef.startsWith("oro-outbox:"), true);
    assert.equal(transport.calls, 1);

    const lost = await enqueueOne(db, "gmail-lost", queuedAt, "run-a", "gmail_api_https");
    const lostTransport = mockTransport(async () => ({ ok: true, httpStatus: 200 }), "gmail_api_https");
    const unknown = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: lost.row!.id,
      scope: scopeFor("gmail-lost"),
      transport: lostTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.row?.providerMessageId, "");
    const retry = mockTransport(undefined, "gmail_api_https");
    const blocked = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: lost.row!.id,
      scope: scopeFor("gmail-lost"),
      transport: retry,
      env: ENABLED,
      now: due,
    });
    assert.equal(blocked.reason, "blind_retry_forbidden");
    assert.equal(retry.calls, 0);
  } finally {
    await db.close();
  }
});

test("timeout, 5xx, and lost response never resend", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T08:20:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    for (const [invoiceId, impl] of [
      ["to-1", async () => ({ ok: false as const, timeout: true as const, error: "lost http response" })],
      ["to-2", async () => ({ ok: false as const, timeout: false as const, error: "upstream 503", httpStatus: 503 })],
    ] as const) {
      const queued = await enqueueOne(db, invoiceId, queuedAt, "run-a", "gmail_api_https");
      const transport = mockTransport(impl, "gmail_api_https");
      const result = await dispatchA9BControlledSend({
        query: db.query,
        outboxId: queued.row!.id,
        scope: scopeFor(invoiceId),
        transport,
        env: ENABLED,
        now: due,
      });
      assert.equal(result.status, "unknown");
      assert.equal(transport.calls, 1);
      const retry = mockTransport(undefined, "gmail_api_https");
      const blocked = await dispatchA9BControlledSend({
        query: db.query,
        outboxId: queued.row!.id,
        scope: scopeFor(invoiceId),
        transport: retry,
        env: ENABLED,
        now: due,
      });
      assert.equal(blocked.reason, "blind_retry_forbidden");
      assert.equal(retry.calls, 0);
    }
  } finally {
    await db.close();
  }
});

test("server-accepted send followed by DB commit failure stays unknown or sending and never resends", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T08:40:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "commit-1", queuedAt);
    const transport = mockTransport();
    const hooked: Query = async (text, params = []) => {
      if (/SET status = 'sent'/.test(text) && /status IN \('sending', 'unknown'\)/.test(text)) {
        throw new Error("commit failed");
      }
      return db.query(text, params);
    };
    const { attachQueryTransaction, queryTransactionRunner } = await import("@/lib/platform/invoices/query-transaction");
    const runner = queryTransactionRunner(db.query);
    assert.ok(runner);
    attachQueryTransaction(hooked, runner!);
    const result = await dispatchA9BControlledSend({
      query: hooked,
      outboxId: queued.row!.id,
      scope: scopeFor("commit-1"),
      transport,
      env: ENABLED,
      now: due,
    });
    assert.equal(["unknown", "sending"].includes(result.status), true);
    assert.equal(transport.calls, 1);
    const retry = mockTransport();
    const blocked = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("commit-1"),
      transport: retry,
      env: ENABLED,
      now: due,
    });
    assert.equal(retry.calls, 0);
    assert.equal(["blind_retry_forbidden", "stranded_sending", "not_queued"].includes(blocked.reason) || blocked.status === "unknown" || blocked.status === "sending", true);
  } finally {
    await db.close();
  }
});

test("stranded sending after restart is never requeued or resent", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T09:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "strand-1", queuedAt);
    await db.query(
      `UPDATE platform.email_outbox
          SET status = 'sending', claimed_at = $2, claim_token = 'claim-strand', attempt_count = 1
        WHERE id = $1::uuid`,
      [queued.row!.id, due.toISOString()],
    );
    const inspected = await inspectStrandedA9BSending({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("strand-1"),
    });
    assert.equal(inspected.status, "sending");
    assert.equal(inspected.reason, "stranded_sending");
    const transport = mockTransport();
    const dispatched = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("strand-1"),
      transport,
      env: ENABLED,
      now: due,
    });
    assert.equal(dispatched.reason, "stranded_sending");
    assert.equal(transport.calls, 0);
    const stored = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [queued.row!.id]);
    assert.equal(stored[0]?.status, "sending");
  } finally {
    await db.close();
  }
});

test("failed attempt after claim stays in cap accounting", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T09:20:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "fail-1", queuedAt);
    const transport = mockTransport(async () => ({ ok: false, timeout: false, error: "mailbox rejected", preAcceptRejected: true, httpStatus: 400 }));
    const failed = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("fail-1"),
      transport,
      env: ENABLED,
      now: due,
    });
    assert.equal(failed.status, "failed");
    await db.query(`UPDATE platform.email_outbox SET attempt_count = 0 WHERE id = $1::uuid`, [queued.row!.id]);
    const ledger = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_send_attempt_ledger`);
    assert.equal(ledger[0]?.n, 1);
    const sum = await db.query<{ attempts: number }>(
      `SELECT COALESCE(SUM(attempt_count), 0)::int AS attempts FROM platform.email_outbox WHERE payload->>'a9bControlledTest' = 'true'`,
    );
    assert.equal(sum[0]?.attempts, 0);
    for (let index = 0; index < 3; index += 1) {
      const extra = await enqueueOne(db, `fail-extra-${index}`, queuedAt);
      const extraTransport = mockTransport(async () => ({ ok: false, timeout: false, error: "mailbox rejected", preAcceptRejected: true, httpStatus: 400 }));
      const extraFailed = await dispatchA9BControlledSend({
        query: db.query,
        outboxId: extra.row!.id,
        scope: scopeFor(`fail-extra-${index}`),
        transport: extraTransport,
        env: ENABLED,
        now: due,
      });
      assert.equal(extraFailed.status, "failed");
    }
    await db.query(`UPDATE platform.email_outbox SET attempt_count = 0 WHERE payload->>'a9bControlledTest' = 'true'`);
    const fifth = await enqueueOne(db, "fail-5", queuedAt);
    const fifthTransport = mockTransport();
    const rejected = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: fifth.row!.id,
      scope: scopeFor("fail-5"),
      transport: fifthTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(rejected.reason, "real_send_cap_exceeded");
    assert.equal(fifthTransport.calls, 0);
    const ledgerAfter = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_send_attempt_ledger`);
    assert.equal(ledgerAfter[0]?.n, 4);
  } finally {
    await db.close();
  }
});

test("Gmail unknown reconcile is manual-only when the live header probe gate is off", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T09:40:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "gate-1", queuedAt, "run-a", "gmail_api_https");
    const timeoutTransport = mockTransport(async () => ({ ok: false, timeout: true, error: "gmail timeout" }), "gmail_api_https");
    const timedOut = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("gate-1"),
      transport: timeoutTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(timedOut.status, "unknown");
    const stored = timedOut.row!;
    const client = gmailClient({
      id: "gmail-gate-1",
      ref: stored.reconciliationRef,
      from: a9bCompanyFromHeader("emoro"),
      to: "zhuyubskl@gmail.com",
      subject: a9bBoundSubject("TEST_INV_gate-1"),
      claimedAt: stored.claimedAt ?? due.toISOString(),
    });
    const gated = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: stored.id,
      scope: scopeFor("gate-1"),
      gmail: client,
      env: ENABLED,
    });
    assert.equal(gated.status, "unknown");
    assert.equal(gated.reason, "manual_reconcile_required");
    const opened = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: stored.id,
      scope: scopeFor("gate-1"),
      gmail: client,
      env: GMAIL_GATES,
    });
    assert.equal(opened.status, "sent");
    assert.equal(opened.row?.providerMessageId, "gmail-gate-1");
    assert.equal(opened.row?.deliveredRfcMessageId, "<rewritten@mail.gmail.com>");
  } finally {
    await db.close();
  }
});

test("readonly query mode can reconcile a unique Gmail SENT match", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T10:00:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "ro-1", queuedAt, "run-a", "gmail_api_https");
    const timeoutTransport = mockTransport(async () => ({ ok: false, timeout: true, error: "gmail timeout" }), "gmail_api_https");
    const timedOut = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("ro-1"),
      transport: timeoutTransport,
      env: ENABLED,
      now: due,
    });
    const stored = timedOut.row!;
    const opened = await reconcileUnknownOutbox({
      query: db.query,
      outboxId: stored.id,
      scope: scopeFor("ro-1"),
      gmail: gmailClient({
        id: "gmail-ro-1",
        ref: stored.reconciliationRef,
        from: a9bCompanyFromHeader("emoro"),
        to: "zhuyubskl@gmail.com",
        subject: a9bBoundSubject("TEST_INV_ro-1"),
        claimedAt: stored.claimedAt ?? due.toISOString(),
      }),
      env: {
        ...GMAIL_GATES,
        INVOICE_A9B_GMAIL_RECONCILE_MODE: "gmail_readonly_query",
        INVOICE_A9B_GMAIL_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.readonly",
      },
    });
    assert.equal(opened.status, "sent");
  } finally {
    await db.close();
  }
});

test("revised resend requires an explicit authorized revision key", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const now = new Date("2026-12-27T10:20:00.000Z");
    const first = await enqueueOne(db, "rev-1", now);
    assert.equal(first.ok, true);
    const blockedQueued = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: await artifactFor("TEST_INV_rev-1"),
      invoice: invoiceFor("rev-1", "TEST_INV_rev-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev",
      now,
      revisionKey: "rev-2",
    });
    assert.equal(blockedQueued.reason, "prior_send_unresolved");
    const { cancelA9BControlledSend } = await import("@/lib/platform/billing/a9b-controlled-send");
    const canceled = await cancelA9BControlledSend({
      query: db.query,
      outboxId: first.row!.id,
      scope: scopeFor("rev-1"),
      now,
    });
    assert.equal(canceled.status, "canceled");
    const denied = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: await artifactFor("TEST_INV_rev-1"),
      invoice: invoiceFor("rev-1", "TEST_INV_rev-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev",
      now,
      revisionKey: "rev-2",
    });
    assert.equal(denied.reason, "revision_authorization_required");
    const emptyReason = await authorizeA9BResend({
      query: db.query,
      business: "emoro",
      invoiceId: "rev-1",
      invoiceNumber: "TEST_INV_rev-1",
      revisionKey: "rev-2",
      authorizedBy: "pat",
      reason: "   ",
      approvedLiveRevisionId: "rev-live-2",
      approvedTaxPdfSha256: "a".repeat(64),
      approvedCompanionPdfSha256: "b".repeat(64),
      approvedRecipient: "zhuyubskl@gmail.com",
    });
    assert.equal(emptyReason.reason, "revision_reason_required");
    const revised = await artifactFor("TEST_INV_rev-1", "rev-live-2");
    const mismatchAuth = await authorizeA9BResend({
      query: db.query,
      business: "emoro",
      invoiceId: "rev-1",
      invoiceNumber: "TEST_INV_rev-1",
      revisionKey: "rev-mismatch",
      authorizedBy: "pat",
      reason: "explicit revised send",
      approvedLiveRevisionId: "rev-live-2",
      approvedTaxPdfSha256: revised.pdfSha256,
      approvedCompanionPdfSha256: revised.companionSha256,
      approvedRecipient: "zhuyubskl@gmail.com",
    });
    assert.equal(mismatchAuth.ok, true);
    const sameArtifact = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: await artifactFor("TEST_INV_rev-1"),
      invoice: invoiceFor("rev-1", "TEST_INV_rev-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev",
      now,
      revisionKey: "rev-mismatch",
    });
    assert.equal(sameArtifact.reason, "revision_authorization_mismatch");
    const auth = await authorizeA9BResend({
      query: db.query,
      business: "emoro",
      invoiceId: "rev-1",
      invoiceNumber: "TEST_INV_rev-1",
      revisionKey: "rev-2",
      authorizedBy: "pat",
      reason: "explicit revised send",
      approvedLiveRevisionId: revised.liveRevisionId,
      approvedTaxPdfSha256: revised.pdfSha256,
      approvedCompanionPdfSha256: revised.companionSha256,
      approvedRecipient: "zhuyubskl@gmail.com",
    });
    assert.equal(auth.ok, true);
    const allowed = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: revised,
      invoice: invoiceFor("rev-1", "TEST_INV_rev-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev",
      now,
      revisionKey: "rev-2",
    });
    assert.equal(allowed.ok, true);
    const replay = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: revised,
      invoice: invoiceFor("rev-1", "TEST_INV_rev-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev-2",
      now,
      revisionKey: "rev-2",
    });
    assert.equal(replay.ok, false);
  } finally {
    await db.close();
  }
});

test("revision consume failure rolls back the queued row and leaves auth unconsumed", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const now = new Date("2026-12-27T11:10:00.000Z");
    const first = await enqueueOne(db, "consume-1", now);
    const { cancelA9BControlledSend } = await import("@/lib/platform/billing/a9b-controlled-send");
    await cancelA9BControlledSend({ query: db.query, outboxId: first.row!.id, scope: scopeFor("consume-1"), now });
    const revised = await artifactFor("TEST_INV_consume-1", "rev-live-2");
    const auth = await authorizeA9BResend({
      query: db.query,
      business: "emoro",
      invoiceId: "consume-1",
      invoiceNumber: "TEST_INV_consume-1",
      revisionKey: "rev-2",
      authorizedBy: "pat",
      reason: "explicit revised send",
      approvedLiveRevisionId: revised.liveRevisionId,
      approvedTaxPdfSha256: revised.pdfSha256,
      approvedCompanionPdfSha256: revised.companionSha256,
      approvedRecipient: "zhuyubskl@gmail.com",
    });
    assert.equal(auth.ok, true);
    setA9BRevisionConsumeTestHook(async () => {
      throw new Error("consume_failed");
    });
    const failed = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: revised,
      invoice: invoiceFor("consume-1", "TEST_INV_consume-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev",
      now,
      revisionKey: "rev-2",
    });
    setA9BRevisionConsumeTestHook(null);
    assert.equal(failed.ok, false);
    const queued = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM platform.email_outbox WHERE invoice_id = 'consume-1' AND status = 'queued'`,
    );
    assert.equal(queued[0]?.n, 0);
    const authRow = await db.query<{ consumed_at: string | null; consumed_by_outbox_id: string | null }>(
      `SELECT consumed_at, consumed_by_outbox_id::text AS consumed_by_outbox_id
         FROM platform.email_send_revision_auth
        WHERE revision_key = 'rev-2'`,
    );
    assert.equal(authRow[0]?.consumed_at, null);
    assert.equal(authRow[0]?.consumed_by_outbox_id, null);
  } finally {
    setA9BRevisionConsumeTestHook(null);
    await db.close();
  }
});

test("concurrent rev-2/rev-3 and unresolved rev-2 unknown block a second family send", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const now = new Date("2026-12-27T11:20:00.000Z");
    const first = await enqueueOne(db, "family-1", now);
    const { cancelA9BControlledSend } = await import("@/lib/platform/billing/a9b-controlled-send");
    await cancelA9BControlledSend({ query: db.query, outboxId: first.row!.id, scope: scopeFor("family-1"), now });
    const revised2 = await artifactFor("TEST_INV_family-1", "rev-live-2");
    const revised3 = await artifactFor("TEST_INV_family-1", "rev-live-3");
    for (const [revisionKey, artifact] of [["rev-2", revised2], ["rev-3", revised3]] as const) {
      const auth = await authorizeA9BResend({
        query: db.query,
        business: "emoro",
        invoiceId: "family-1",
        invoiceNumber: "TEST_INV_family-1",
        revisionKey,
        authorizedBy: "pat",
        reason: "explicit revised send",
        approvedLiveRevisionId: artifact.liveRevisionId,
        approvedTaxPdfSha256: artifact.pdfSha256,
        approvedCompanionPdfSha256: artifact.companionSha256,
        approvedRecipient: "zhuyubskl@gmail.com",
      });
      assert.equal(auth.ok, true);
    }
    const [left, right] = await Promise.all([
      enqueueA9BControlledSend({
        query: db.query, env: ENABLED, artifact: revised2, invoice: invoiceFor("family-1", "TEST_INV_family-1"),
        recipient: "zhuyubskl@gmail.com", testRunId: "run-rev-2", now, revisionKey: "rev-2",
      }),
      enqueueA9BControlledSend({
        query: db.query, env: ENABLED, artifact: revised3, invoice: invoiceFor("family-1", "TEST_INV_family-1"),
        recipient: "zhuyubskl@gmail.com", testRunId: "run-rev-3", now, revisionKey: "rev-3",
      }),
    ]);
    assert.equal([left, right].filter((item) => item.ok).length, 1);
    const unresolved = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM platform.email_outbox
        WHERE invoice_id = 'family-1' AND status IN ('queued', 'sending', 'unknown')`,
    );
    assert.equal(unresolved[0]?.n, 1);
    const winner = left.ok ? left : right;
    const due = new Date(now.getTime() + UNDO_SEND_WINDOW_MS);
    const timeoutTransport = mockTransport(async () => ({ ok: false, timeout: true, error: "gmail timeout" }));
    const unknown = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: winner.row!.id,
      scope: scopeFor("family-1", winner.row!.payload.testRunId as string),
      transport: timeoutTransport,
      env: ENABLED,
      now: due,
    });
    assert.equal(unknown.status, "unknown");
    const blocked = await enqueueA9BControlledSend({
      query: db.query,
      env: ENABLED,
      artifact: left.ok ? revised3 : revised2,
      invoice: invoiceFor("family-1", "TEST_INV_family-1"),
      recipient: "zhuyubskl@gmail.com",
      testRunId: "run-rev-later",
      now,
      revisionKey: left.ok ? "rev-3" : "rev-2",
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "prior_send_unresolved");
    const second = mockTransport();
    await dispatchA9BControlledSend({
      query: db.query,
      outboxId: winner.row!.id,
      scope: scopeFor("family-1", winner.row!.payload.testRunId as string),
      transport: second,
      env: ENABLED,
      now: due,
    });
    assert.equal(second.calls, 0);
  } finally {
    await db.close();
  }
});

test("claimed failed rows block re-enqueue across testRunId and transport without revision auth", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T10:50:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "claimed-fail-1", queuedAt, "run-a", "smtp_465");
    const failed = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("claimed-fail-1"),
      transport: mockTransport(async () => ({ ok: false, timeout: false, error: "rejected", preAcceptRejected: true, httpStatus: 422 }), "smtp_465"),
      env: ENABLED,
      now: due,
    });
    assert.equal(failed.status, "failed");
    const retry = await enqueueOne(db, "claimed-fail-1", queuedAt, "run-b", "gmail_api_https");
    assert.equal(retry.ok, false);
    assert.equal(retry.reason, "logical_send_exists");
  } finally {
    await db.close();
  }
});

test("ambiguous transport failure stays unknown and blocks cross-transport re-enqueue", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openA9Pg();
  try {
    const queuedAt = new Date("2026-12-27T10:40:00.000Z");
    const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
    const queued = await enqueueOne(db, "amb-1", queuedAt, "run-a", "smtp_465");
    const first = mockTransport(async () => ({ ok: false, timeout: false, error: "connection reset" }), "smtp_465");
    const unknown = await dispatchA9BControlledSend({
      query: db.query,
      outboxId: queued.row!.id,
      scope: scopeFor("amb-1"),
      transport: first,
      env: ENABLED,
      now: due,
    });
    assert.equal(unknown.status, "unknown");
    const retry = await enqueueOne(db, "amb-1", queuedAt, "run-b", "gmail_api_https");
    assert.equal(retry.ok, false);
    const second = mockTransport(undefined, "gmail_api_https");
    if (retry.row) {
      await dispatchA9BControlledSend({
        query: db.query,
        outboxId: retry.row.id,
        scope: scopeFor("amb-1", "run-b"),
        transport: second,
        env: ENABLED,
        now: due,
      });
    }
    assert.equal(second.calls, 0);
    assert.equal(first.calls, 1);
  } finally {
    await db.close();
  }
});
