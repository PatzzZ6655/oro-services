import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  atomicBeforePost,
  dispatchProductionGmailSend,
  enqueueProductionGmailSend,
  probeProductionGmailReadiness,
} from "@/lib/platform/gmail-production/production-send";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { loadAuthoritativeInvoiceSource, publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { STAGE2_PASSED_PROBES } from "@/lib/platform/gmail-production/stage2-probes";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import type { Query } from "@/lib/jobs/queries";

const TAX = Buffer.from("%PDF-tax-invoice-bytes-stage2a");
const COMPANION = Buffer.from("%PDF-work-summary-bytes-stage2a");
const TEXT = "Synthetic supervised production probe.";
const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
};
const STAGE2B = {
  INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openStage2Pg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  return db;
}

async function seedInvoice(db: Awaited<ReturnType<typeof openStage2Pg>>, invoiceNumber: string, extras: { isTest?: boolean; inactive?: boolean; business?: "emoro" | "emporo" } = {}) {
  const business = extras.business ?? "emoro";
  const jobId = `job-${invoiceNumber}`;
  const notionId = `notion-${invoiceNumber}`;
  await db.query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1, $2, $3, 'has_contact', 'In Progress')`,
    [jobId, business, invoiceNumber],
  );
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (
       kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
       make_hook_used, created_by, note, sections
     ) VALUES ('invoice', $1, $2, $3, false, $4, '', 1, 'issued', 'general', false, 'stage2a', $4, '{}'::jsonb)
     RETURNING id::text AS id`,
    [business, jobId, extras.isTest !== false, invoiceNumber],
  );
  const invoiceId = inserted[0]!.id;
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1, $2, $3, $4, 'Draft', 'general', 100.00, 'draft', 'not_sent', $5)`,
    [notionId, business, invoiceNumber, jobId, extras.inactive !== false],
  );
  await db.query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ($1, 'auto_mapped', 1, 'Draft')`,
    [notionId],
  );
  const published = await publishAuthoritativeInvoicePdfs({
    query: db.query,
    business,
    invoiceId,
    invoiceNumber,
    liveVersion: "1",
    taxPdf: TAX,
    companionPdf: COMPANION,
  });
  assert.equal(published.ok, true);
  return { invoiceId, jobId, notionId, invoiceNumber, business };
}

function mockTransport(impl?: () => Promise<{ ok: true; providerMessageId: string; threadId: string; httpStatus: number } | { ok: false; timeout: true; error: string }>) {
  let sends = 0;
  return {
    sends: () => sends,
    transport: {
      async send(_message: unknown, ctx: { beforePost: () => Promise<{ ok: true } | { ok: false; reason: string }> }) {
        const gate = await ctx.beforePost();
        if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
        sends += 1;
        if (impl) return impl();
        return { ok: true as const, providerMessageId: `gmail-${sends}`, threadId: "t1", httpStatus: 200 };
      },
    },
  };
}

function countingQuery(query: Query): { query: Query; writes: () => number } {
  let writes = 0;
  const wrapped = (async (text: string, params?: unknown[]) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE)/i.test(text)) writes += 1;
    return query(text, params);
  }) as Query;
  return { query: wrapped, writes: () => writes };
}

function probeClient() {
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() { return { messages: [], nextPageToken: null, resultSizeEstimate: 0 }; },
    async getMessage(request: { id: string }) {
      const probe = STAGE2_PASSED_PROBES.find((item) => item.id === request.id)!;
      return {
        id: probe.id,
        labelIds: ["SENT"],
        payload: {
          headers: [
            { name: "X-ORO-Outbox-Ref", value: probe.expectedRef },
            { name: "Message-ID", value: probe.expectedRfcMessageId },
            { name: "From", value: probe.expectedFrom },
            { name: "To", value: probe.expectedTo },
            { name: "Subject", value: probe.expectedSubject },
          ],
        },
      };
    },
  };
}

test("F44 Stage 2B probe performs 0 DB writes and does not require a gate row", async () => {
  const db = await openStage2Pg();
  try {
    const counted = countingQuery(db.query);
    const probed = await probeProductionGmailReadiness({
      query: counted.query,
      env: STAGE2B,
      gmail: probeClient(),
    });
    assert.equal(probed.writes, 0);
    assert.equal(counted.writes(), 0);
    const gates = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoice_gmail_send_gate`);
    assert.equal(gates[0]?.n, "0");

    const owner = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      body: { mode: "probe" },
      query: counted.query,
      env: STAGE2B,
      gmail: probeClient(),
    });
    const ownerBody = await owner.json() as { writes?: number; overallOk?: boolean };
    assert.equal(counted.writes(), 0);
    assert.equal(ownerBody.writes, 0);
  } finally {
    await db.close();
  }
});

test("F47 real invoice in synthetic mode fails before attachment reads", async () => {
  const db = await openStage2Pg();
  try {
    const real = await seedInvoice(db, "EMB_INV_0199", { isTest: false, inactive: false });
    let attachmentReads = 0;
    const query = (async (text: string, params?: unknown[]) => {
      if (text.includes("invoice_send_attachment") || text.includes("invoice_published_pdf")) attachmentReads += 1;
      return db.query(text, params);
    }) as Query;
    const source = await loadAuthoritativeInvoiceSource({
      query,
      jobId: real.jobId,
      invoiceNumber: real.invoiceNumber,
      env: ENABLED,
    });
    assert.equal(source.ok, false);
    if (!source.ok) assert.equal(source.reason, "synthetic_record_required");
    assert.equal(attachmentReads, 0);
  } finally {
    await db.close();
  }
});

test("F46 atomicBeforePost binds org_id+business and fail-closes missing gate", async () => {
  const db = await openStage2Pg();
  try {
    const missing = await atomicBeforePost({
      query: db.query,
      orgId: "oro",
      outboxId: "00000000-0000-4000-8000-000000000001",
      claimToken: "claim",
      approvalId: "00000000-0000-4000-8000-000000000002",
      business: "emoro",
      familyKey: "family",
      barrierClaimToken: "barrier",
      env: ENABLED,
      now: new Date(),
    });
    assert.equal(missing.ok, false);
  } finally {
    await db.close();
  }
});

test("F49/F50 gate OFF, expired window, version drift, forged recipient, concurrent send, unknown freeze", async () => {
  const db = await openStage2Pg();
  try {
    const seeded = await seedInvoice(db, "TEST_INV_S910");
    const approval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: seeded.invoiceId,
      invoiceNumber: seeded.invoiceNumber,
      invoiceVersion: "1",
      rootInvoiceId: seeded.invoiceId,
      notionId: seeded.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: `Tax Invoice ${seeded.invoiceNumber}`,
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(approval.ok, true);
    if (!approval.ok) throw new Error("approval");

    const queuedAt = new Date();
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: seeded.jobId,
      env: ENABLED,
      now: queuedAt,
      allowStage1MockSynthetic: true,
});
    assert.equal(queued.ok, true, queued.reason);

    const off = mockTransport();
    const gated = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS + 1000),
      transport: off.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(gated.ok, false);
    assert.equal(off.sends(), 0);
    const failed = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [queued.row!.id]);
    assert.equal(failed[0]?.status === "failed" || failed[0]?.status === "queued" || failed[0]?.status === "sending", true);

    const expiredSeed = await seedInvoice(db, "TEST_INV_S911");
    await db.query(`DELETE FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const expiredApproval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: expiredSeed.invoiceId,
      invoiceNumber: expiredSeed.invoiceNumber,
      invoiceVersion: "1",
      rootInvoiceId: expiredSeed.invoiceId,
      notionId: expiredSeed.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 30_000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(expiredApproval.ok, true);
    if (!expiredApproval.ok) throw new Error("expired approval");
    const expiredQueue = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: expiredApproval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: expiredSeed.jobId,
      env: ENABLED,
      now: new Date(),
      allowStage1MockSynthetic: true,
});
    assert.equal(expiredQueue.ok, false);
    assert.equal(expiredQueue.reason, "remaining_window_insufficient");

    const drift = await seedInvoice(db, "TEST_INV_S912");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET lifecycle_version = 2 WHERE notion_id = $1`, [drift.notionId]);
    const drifted = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: drift.jobId,
      invoiceNumber: drift.invoiceNumber,
      env: ENABLED,
    });
    assert.equal(drifted.ok, false);

    const forged = await seedInvoice(db, "TEST_INV_S913");
    const forgedApproval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: forged.invoiceId,
      invoiceNumber: forged.invoiceNumber,
      invoiceVersion: "1",
      rootInvoiceId: forged.invoiceId,
      notionId: forged.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      ccHeader: "other@example.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(forgedApproval.ok, true);
    if (!forgedApproval.ok) throw new Error("forged");
    await db.query(`DELETE FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const forgedQueued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: forgedApproval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: forged.jobId,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(forgedQueued.ok, true, forgedQueued.reason);
    await db.query(`UPDATE platform.invoice_send_approval SET to_header = 'pm@example.com', cc_header = 'cc@example.com', bcc_header = 'bcc@example.com' WHERE id = $1::uuid`, [forgedApproval.approval.id]);
    const forgedSend = mockTransport();
    const forgedResult = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: forgedQueued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: forgedSend.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(forgedResult.ok, false);
    assert.equal(forgedSend.sends(), 0);

    await db.query(`DELETE FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const race = await seedInvoice(db, "TEST_INV_S914");
    const raceApproval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: race.invoiceId,
      invoiceNumber: race.invoiceNumber,
      invoiceVersion: "1",
      rootInvoiceId: race.invoiceId,
      notionId: race.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(raceApproval.ok, true);
    if (!raceApproval.ok) throw new Error("race");
    const raceQueued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: raceApproval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: race.jobId,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(raceQueued.ok, true, raceQueued.reason);
    const due = new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000);
    const t1 = mockTransport();
    const t2 = mockTransport();
    const [a, b] = await Promise.all([
      dispatchProductionGmailSend({ query: db.query, outboxId: raceQueued.row!.id, actorEmail: "pat.z@orosvc.com", env: ENABLED, now: due, transport: t1.transport, allowStage1MockSynthetic: true }),
      dispatchProductionGmailSend({ query: db.query, outboxId: raceQueued.row!.id, actorEmail: "pat.z@orosvc.com", env: ENABLED, now: due, transport: t2.transport, allowStage1MockSynthetic: true }),
    ]);
    assert.equal(t1.sends() + t2.sends() <= 1, true);
    assert.equal(a.ok === true && b.ok === true, false);

    const unknownSeed = await seedInvoice(db, "TEST_INV_S915");
    const unknownApproval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: unknownSeed.invoiceId,
      invoiceNumber: unknownSeed.invoiceNumber,
      invoiceVersion: "1",
      rootInvoiceId: unknownSeed.invoiceId,
      notionId: unknownSeed.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(unknownApproval.ok, true);
    if (!unknownApproval.ok) throw new Error("unknown");
    const unknownQueued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: unknownApproval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: unknownSeed.jobId,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(unknownQueued.ok, true, unknownQueued.reason);
    const timeoutTransport = mockTransport(async () => ({ ok: false as const, timeout: true as const, error: "gmail_send_timeout" }));
    const unknown = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: unknownQueued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: timeoutTransport.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(unknown.reason, "unknown");
    const retry = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: unknownQueued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 2000),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(retry.ok, false);
    assert.equal(retry.reason === "not_queued" || retry.reason === "unknown", true);

    await assert.rejects(() => db.query(`UPDATE platform.invoice_gmail_send_attempt_ledger SET attempt_no = 9`));
    await assert.rejects(() => db.query(`DELETE FROM platform.invoice_gmail_send_attempt_ledger`));
  } finally {
    await db.close();
  }
});

test("F46 close-only gate does not require invoice identity or SEND_ENABLED", async () => {
  const db = await openStage2Pg();
  try {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const closed = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      body: { mode: "gate", org_id: "oro", business: "emoro", enabled: false },
      query: db.query,
      env: {},
    });
    assert.equal(closed.status, 200);
    const gate = await db.query<{ send_enabled: boolean; revoked: boolean }>(`SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id = 'oro' AND business = 'emoro'`);
    assert.equal(gate[0]?.send_enabled, false);
    assert.equal(gate[0]?.revoked, true);
  } finally {
    await db.close();
  }
});
