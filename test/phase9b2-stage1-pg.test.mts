import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { A9B_MAX_REAL_SEND_ATTEMPTS } from "@/lib/platform/billing/a9b-controlled-send";
import { createInvoiceSendApproval, consumeInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { createPostgresDurableAttachmentStore, readVerifiedDualAttachments } from "@/lib/platform/gmail-production/attachment-store";
import { bindOwnerActor } from "@/lib/platform/gmail-production/auth";
import { claimInvoiceFamilyBarrier, readInvoiceFamilyBarrier } from "@/lib/platform/gmail-production/family-barrier";
import { invoiceBaseFamilyKey, invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  cancelProductionGmailSend,
  dispatchProductionGmailSend,
  enqueueProductionGmailSend,
  failCleanPrePost,
  probeProductionGmailReadiness,
  recoverUnknownProductionSend,
  setProductionLiveGateTestHook,
  setProductionTokenRefreshTestHook,
} from "@/lib/platform/gmail-production/production-send";
import { claimLegacySmtpFamilySend, completeLegacySmtpFamilySend, failLegacySmtpFamilySend } from "@/lib/platform/gmail-production/legacy-barrier";
import { clearStage1SchemaReadyCache, detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { invoiceHasBlockingSendHistory, loadAuthoritativeInvoiceRecord, loadAuthoritativeInvoiceSource, publishAuthoritativeInvoicePdfs, sourceStoreKey } from "@/lib/platform/gmail-production/source-record";
import { resolveRootInvoiceId } from "@/lib/platform/gmail-production/family-key";
import { detectStage1SchemaStatus } from "@/lib/platform/gmail-production/schema-ready";
import { sendProductionGmailMessage } from "@/lib/platform/gmail-production/transport";
import { clearProductionGmailTokenCache } from "@/lib/platform/gmail-production/oauth";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import type { GmailMetadataMessage, GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const TAX = Buffer.from("%PDF-tax-invoice-bytes-stage1");
const COMPANION = Buffer.from("%PDF-work-summary-bytes-stage1");
const TEXT = "Please find the tax invoice attached.";
const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: undefined,
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openStage1Pg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  clearStage1SchemaReadyCache(db.query);
  return db;
}

async function seedInvoice(db: Awaited<ReturnType<typeof openStage1Pg>>, invoiceNumber: string, business: "emoro" | "emporo" = "emoro", extras: { revision?: number; supersedesId?: string | null; sent?: boolean } = {}) {
  const jobId = `job-${invoiceNumber}`;
  const notionId = `notion-${invoiceNumber}`;
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (
       kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
       make_hook_used, created_by, note, sections, supersedes_id
     ) VALUES ('invoice', $1, $2, true, false, $3, '', $4, 'issued', 'general', false, 'stage1', $3, '{}'::jsonb, $5::uuid)
     RETURNING id::text AS id`,
    [business, jobId, invoiceNumber, extras.revision ?? 1, extras.supersedesId ?? null],
  );
  const invoiceId = inserted[0]!.id;
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1, $2, $3, 'Draft', 'general', 100.00, 'draft', $4, true)`,
    [notionId, business, invoiceNumber, extras.sent ? "sent" : "not_sent"],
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
  if (extras.sent) {
    await db.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'sent', $2::jsonb)`,
      [invoiceId, JSON.stringify({ number: invoiceNumber, emailed: true })],
    );
  }
  return { invoiceId, jobId, notionId, invoiceNumber, business };
}

async function approve(db: Awaited<ReturnType<typeof openStage1Pg>>, seeded: Awaited<ReturnType<typeof seedInvoice>>, patch: { expiresAt?: Date; toHeader?: string } = {}) {
  const created = await createInvoiceSendApproval({
    query: db.query,
    business: seeded.business,
    invoiceId: seeded.invoiceId,
    invoiceNumber: seeded.invoiceNumber,
    invoiceVersion: "1",
    rootInvoiceId: seeded.invoiceId,
    notionId: seeded.notionId,
    taxPdfSha256: sha256PdfBytes(TAX),
    companionPdfSha256: sha256PdfBytes(COMPANION),
    fromHeader: productionSendAs(seeded.business).header,
    toHeader: patch.toHeader ?? "zhuyubskl@gmail.com",
    subject: `Tax Invoice ${seeded.invoiceNumber}`,
    bodySha256: bodySha256(TEXT),
    bodyText: TEXT,
    sendMode: "synthetic_probe",
    expiresAt: patch.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    authorizedBy: "pat.z@orosvc.com",
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("approval");
  return created.approval;
}

function mockTransport(impl?: () => Promise<{ ok: true; providerMessageId: string; threadId: string; httpStatus: number } | { ok: false; timeout: true; error: string } | { ok: false; timeout: false; error: string; preAcceptRejected?: boolean }>) {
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

function afterUndo(now = new Date()): Date {
  return new Date(now.getTime() + UNDO_SEND_WINDOW_MS + 1000);
}

async function enqueueAndReady(db: Awaited<ReturnType<typeof openStage1Pg>>, invoiceNumber: string) {
  const existingGate = await db.query<{ send_enabled: boolean }>(`SELECT send_enabled FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
  if (existingGate[0]?.send_enabled !== true) {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
  }
  const seeded = await seedInvoice(db, invoiceNumber);
  const approval = await approve(db, seeded);
  const queuedAt = new Date();
  const queued = await enqueueProductionGmailSend({
    query: db.query,
    approvalId: approval.id,
    actorEmail: "pat.z@orosvc.com",
    jobId: seeded.jobId,
    env: ENABLED,
    now: queuedAt,
    allowStage1MockSynthetic: true,
  });
  assert.equal(queued.ok, true, queued.reason);
  return { seeded, approval, queued, queuedAt };
}

async function enqueuePinnedEmoro(db: Awaited<ReturnType<typeof openStage1Pg>>) {
  const fixture = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S901")!;
  const existingGate = await db.query<{ send_enabled: boolean }>(`SELECT send_enabled FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
  if (existingGate[0]?.send_enabled !== true) {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
  }
  await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1,$2,$3,'has_contact','Cancelled') ON CONFLICT (notion_id) DO NOTHING`, [fixture.jobId, fixture.business, fixture.invoiceNumber]);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice',$1,$2,true,false,$3,'',1,'issued','general',false,'stage1',$3,'{}'::jsonb) RETURNING id::text AS id`,
    [fixture.business, fixture.jobId, fixture.invoiceNumber],
  );
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
    [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
  );
  await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [fixture.notionId]);
  const published = await publishAuthoritativeInvoicePdfs({
    query: db.query, business: fixture.business, invoiceId: inserted[0]!.id, invoiceNumber: fixture.invoiceNumber, liveVersion: "1", taxPdf: fixture.taxPdf, companionPdf: fixture.companionPdf,
  });
  assert.equal(published.ok, true);
  const seeded = { invoiceId: inserted[0]!.id, jobId: fixture.jobId, notionId: fixture.notionId, invoiceNumber: fixture.invoiceNumber, business: fixture.business };
  const approval = await createInvoiceSendApproval({
    query: db.query,
    business: "emoro",
    invoiceId: seeded.invoiceId,
    invoiceNumber: seeded.invoiceNumber,
    invoiceVersion: "1",
    rootInvoiceId: seeded.invoiceId,
    notionId: seeded.notionId,
    taxPdfSha256: fixture.taxSha256,
    companionPdfSha256: fixture.companionSha256,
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
  });
  assert.equal(queued.ok, true, queued.reason);
  return { seeded, approval: approval.approval, queued, queuedAt };
}

test("068 schema is required and 067 alone is not treated as Stage 1 ready", async () => {
  const db = await openIsolatedPg();
  try {
    assert.equal(await detectStage1SchemaReady(db.query), false);
    await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
    clearStage1SchemaReadyCache(db.query);
    assert.equal(await detectStage1SchemaReady(db.query), true);
  } finally {
    await db.close();
  }
});

test("flags OFF and missing credentials keep production send disabled", async () => {
  const db = await openStage1Pg();
  try {
    const seeded = await seedInvoice(db, "TEST_INV_S1001");
    const approval = await approve(db, seeded);
    const disabled = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: seeded.jobId,
      env: {},
      allowStage1MockSynthetic: true,
});
    assert.equal(disabled.reason, "production_send_off");
  } finally {
    await db.close();
  }
});

test("F30 owner auth, source PDFs, lifecycle, and synthetic recipient isolation", async () => {
  const db = await openStage1Pg();
  try {
    const seeded = await seedInvoice(db, "TEST_INV_S1030");
    const staff = bindOwnerActor({
      session: { email: "staff@orosvc.com", name: "Staff" },
      record: { orgId: "oro", business: "emoro", invoiceId: seeded.invoiceId, invoiceNumber: seeded.invoiceNumber, notionId: seeded.notionId, rootInvoiceId: seeded.invoiceId, liveVersion: "1" },
      allowlistRaw: "pat.z@orosvc.com,staff@orosvc.com",
    });
    assert.equal(staff.ok, false);
    if (!staff.ok) assert.equal(staff.status, 403);
    const cross = bindOwnerActor({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      record: { orgId: "oro", business: "emoro", invoiceId: seeded.invoiceId, invoiceNumber: seeded.invoiceNumber, notionId: seeded.notionId, rootInvoiceId: seeded.invoiceId, liveVersion: "1" },
      clientBusiness: "emporo",
    });
    assert.equal(cross.ok, false);
    const source = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      pmEmail: "pm@example.com",
      allowStage1MockSynthetic: true,
});
    assert.equal(source.ok, true);
    if (source.ok) {
      assert.equal(source.source.recipient, "zhuyubskl@gmail.com");
      assert.notEqual(source.source.recipient, "pm@example.com");
    }
    await db.query(`UPDATE platform.invoice_lifecycle_review SET lifecycle_version = 2 WHERE notion_id = $1`, [seeded.notionId]);
    const stale = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "version_mismatch");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET review_state = 'pending_manual_review' WHERE notion_id = $1`, [seeded.notionId]);
    const blocked = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.reason, "pending_manual_review");
    const rejected = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-0000-0000-000000000000",
      actorEmail: "pat.z@orosvc.com",
      jobId: seeded.jobId,
      env: ENABLED,
      taxInvoicePdf: TAX,
      text: TEXT,
      allowStage1MockSynthetic: true,
});
    assert.equal(rejected.reason, "client_payload_rejected");
  } finally {
    await db.close();
  }
});

test("F31 10-minute undo window, cancel race, revoke after consume, and expiry", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1031");
    const early = mockTransport();
    const skipped = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: ready.queuedAt,
      transport: early.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(skipped.reason, "undo_window_open");
    assert.equal(early.sends(), 0);
    const clientPdf = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: early.transport,
      taxInvoicePdf: TAX,
      allowStage1MockSynthetic: true,
});
    assert.equal(clientPdf.reason, "client_payload_rejected");

    const cancelReady = await enqueueAndReady(db, "TEST_INV_S1032");
    const [canceled, raced] = await Promise.all([
      cancelProductionGmailSend({
        query: db.query,
        outboxId: cancelReady.queued.row!.id,
        actorEmail: "pat.z@orosvc.com",
        business: "emoro",
        invoiceId: cancelReady.seeded.invoiceId,
        now: cancelReady.queuedAt,
      }),
      dispatchProductionGmailSend({
        query: db.query,
        outboxId: cancelReady.queued.row!.id,
        actorEmail: "pat.z@orosvc.com",
        env: ENABLED,
        now: afterUndo(cancelReady.queuedAt),
        transport: mockTransport().transport,
        allowStage1MockSynthetic: true,
}),
    ]);
    assert.equal([canceled.ok, raced.ok || raced.reason === "accepted_but_unverified"].filter(Boolean).length >= 1, true);
    assert.equal(canceled.ok || raced.reason === "canceled" || raced.reason === "not_queued" || raced.reason === "undo_window_open" || raced.reason === "approval_revoked", true);

    const revokeReady = await enqueueAndReady(db, "TEST_INV_S1033");
    assert.equal(await revokeInvoiceSendApproval({ query: db.query, approvalId: revokeReady.approval.id }), true);
    const revokedDispatch = mockTransport();
    const revoked = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: revokeReady.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(revokeReady.queuedAt),
      transport: revokedDispatch.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(revoked.reason, "approval_revoked");
    assert.equal(revokedDispatch.sends(), 0);

    const expiredSeed = await seedInvoice(db, "TEST_INV_S1034");
    const expiredApproval = await approve(db, expiredSeed, { expiresAt: new Date(Date.now() - 1000) });
    const expired = await consumeInvoiceSendApproval({
      query: db.query,
      approvalId: expiredApproval.id,
      consumedBy: "pat.z@orosvc.com",
      expected: {
        taxPdfSha256: sha256PdfBytes(TAX),
        companionPdfSha256: sha256PdfBytes(COMPANION),
        fromHeader: productionSendAs("emoro").header,
        toHeader: "zhuyubskl@gmail.com",
        ccHeader: "",
        bccHeader: "",
        subject: `Tax Invoice ${expiredSeed.invoiceNumber}`,
        bodySha256: bodySha256(TEXT),
        invoiceVersion: "1",
      },
    });
    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "approval_expired");
  } finally {
    await db.close();
  }
});

test("concurrent dual workers racing on the same invoice family", async () => {
  const db = await openStage1Pg();
  try {
    const [first, second] = await Promise.all([
      claimInvoiceFamilyBarrier({ query: db.query, business: "emoro", invoiceId: "inv-race", invoiceNumber: "EMB_INV_1002", path: "gmail_api_https" }),
      claimInvoiceFamilyBarrier({ query: db.query, business: "emoro", invoiceId: "inv-race", invoiceNumber: "EMB_INV_1002", path: "gmail_api_https" }),
    ]);
    assert.equal([first, second].filter((item) => item.ok).length, 1);
  } finally {
    await db.close();
  }
});

test("legacy SMTP route vs new Gmail path concurrent race", async () => {
  const db = await openStage1Pg();
  try {
    const [legacy, gmail] = await Promise.all([
      claimLegacySmtpFamilySend({ query: db.query, business: "emoro", invoiceId: "inv-cross", invoiceNumber: "EMB_INV_1003", rootInvoiceId: "inv-cross" }),
      claimInvoiceFamilyBarrier({ query: db.query, business: "emoro", invoiceId: "inv-cross", invoiceNumber: "EMB_INV_1003", path: "gmail_api_https" }),
    ]);
    assert.equal([legacy.ok, gmail.ok].filter(Boolean).length, 1);
  } finally {
    await db.close();
  }
});

test("F32 historical legacy sent, canonical revision family, rollback barrier, SMTP uncertain", async () => {
  const db = await openStage1Pg();
  try {
    const sent = await seedInvoice(db, "TEST_INV_S1040", "emoro", { sent: true });
    const history = await invoiceHasBlockingSendHistory({
      query: db.query,
      jobId: sent.jobId,
      invoiceId: sent.invoiceId,
      invoiceNumber: sent.invoiceNumber,
    });
    assert.equal(history.blocked, true);
    const approval = await approve(db, sent);
    const blocked = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: sent.jobId,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(blocked.ok, false);

    const original = invoiceBaseFamilyKey({ business: "emoro", invoiceId: "root-1", invoiceNumber: "EMB_INV_100" });
    const revision = invoiceBaseFamilyKey({ business: "emoro", invoiceId: "rev-2", invoiceNumber: "EMB_INV_100-R1", rootInvoiceId: "root-1" });
    assert.equal(original, revision);
    const first = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "root-1",
      invoiceNumber: "EMB_INV_100",
      path: "gmail_api_https",
    });
    assert.equal(first.ok, true);
    if (first.ok) {
      await db.query(`UPDATE platform.invoice_send_family_barrier SET state = 'sent' WHERE family_key = $1`, [first.row.familyKey]);
    }
    const cross = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "rev-2",
      invoiceNumber: "EMB_INV_100-R1",
      rootInvoiceId: "root-1",
      revisionKey: "r1",
      path: "legacy_smtp",
    });
    assert.equal(cross.ok, false);

    const gmailSent = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-roll",
      invoiceNumber: "EMB_INV_1041",
      path: "gmail_api_https",
    });
    assert.equal(gmailSent.ok, true);
    if (gmailSent.ok) {
      await db.query(`UPDATE platform.invoice_send_family_barrier SET state = 'unknown' WHERE family_key = $1`, [gmailSent.row.familyKey]);
    }
    const rollbackLegacy = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-roll",
      invoiceNumber: "EMB_INV_1041",
      rootInvoiceId: "inv-roll",
      env: {},
    });
    assert.equal(rollbackLegacy.ok, false);

    const claimed = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-smtp",
      invoiceNumber: "EMB_INV_1042",
      rootInvoiceId: "inv-smtp",
    });
    assert.equal(claimed.ok, true);
    if (claimed.ok && claimed.row) {
      await failLegacySmtpFamilySend({ query: db.query, business: "emoro", row: claimed.row, uncertain: true });
      const stored = await readInvoiceFamilyBarrier({ query: db.query, business: "emoro", invoiceId: "inv-smtp", invoiceNumber: "EMB_INV_1042" });
      assert.equal(stored?.state, "unknown");
    }
  } finally {
    await db.close();
  }
});

test("lost HTTP response stays unknown and recovery is read-only unique match", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1004");
    const lost = mockTransport(async () => ({ ok: false, timeout: true, error: "gmail_send_timeout" }));
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: lost.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(sent.status, "unknown");
    assert.equal(lost.sends(), 1);
    const retry = mockTransport();
    const blocked = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: retry.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(blocked.ok, false);
    assert.equal(retry.sends(), 0);
    const row = sent.row;
    assert.ok(row);
    const client: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [{ id: "gmail-recovered" }] }; },
      async getMessage(): Promise<GmailMetadataMessage> {
        return {
          id: "gmail-recovered",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: row!.reconciliationRef },
              { name: "Message-ID", value: "<recovered@mail.gmail.com>" },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: `Tax Invoice ${ready.seeded.invoiceNumber}` },
            ],
          },
        };
      },
    };
    const recovered = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: row!.id,
      gmail: client,
      env: ENABLED,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.deliveryState, "sent_confirmed");
    assert.equal(recovered.row?.payload.inboxDeliveryProven, false);
  } finally {
    await db.close();
  }
});

test("post-send DB write failure keeps a barrier across restart", async () => {
  const db = await openStage1Pg();
  try {
    const claimed = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-persist",
      invoiceNumber: "EMB_INV_1005",
      rootInvoiceId: "inv-persist",
    });
    assert.equal(claimed.ok, true);
    if (!claimed.ok || !claimed.row) return;
    const persisted = await completeLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      row: claimed.row,
      persistInvoiceSent: async () => {
        throw new Error("db write failed");
      },
    });
    assert.equal(persisted.ok, false);
    clearStage1SchemaReadyCache(db.query);
    const again = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-persist",
      invoiceNumber: "EMB_INV_1005",
      path: "gmail_api_https",
    });
    assert.equal(again.ok, false);
  } finally {
    await db.close();
  }
});

test("F33 final pre-POST DB gate catches revocation during token refresh", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1006");
    setProductionTokenRefreshTestHook(async () => {
      await revokeInvoiceSendApproval({ query: db.query, approvalId: ready.approval.id });
    });
    const transport = mockTransport();
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    setProductionTokenRefreshTestHook(null);
    assert.equal(sent.ok, false);
    assert.equal(transport.sends(), 0);
    assert.equal(sent.reason, "approval_revoked");
  } finally {
    setProductionTokenRefreshTestHook(null);
    await db.close();
  }
});

test("revocation race immediately before final POST is blocked by the live DB gate", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1016");
    setProductionLiveGateTestHook(async () => {
      await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: false, revoked: true, updatedBy: "pat.z@orosvc.com" });
    });
    const transport = mockTransport();
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    setProductionLiveGateTestHook(null);
    assert.equal(sent.ok, false);
    assert.equal(transport.sends(), 0);
    assert.match(sent.reason, /send_gate/);
  } finally {
    setProductionLiveGateTestHook(null);
    await db.close();
  }
});

test("org/brand isolation and one-time approval consumption, expiry, revocation, and PDF tamper", async () => {
  const db = await openStage1Pg();
  try {
    const mixed = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-mix",
      invoiceNumber: "EMB_INV_1008",
      invoiceVersion: "1",
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emporo").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      expiresAt: new Date(Date.now() + 60_000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(mixed.ok, false);

    const ready = await enqueueAndReady(db, "TEST_INV_S1007");
    const transport = mockTransport();
    const ok = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(ok.deliveryState, "accepted_unverified");
    assert.equal(ok.row?.payload.inboxDeliveryProven, false);
    const shortcut = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      metadataVerified: true,
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(shortcut.reason, "metadata_shortcut_rejected");

    const store = createPostgresDurableAttachmentStore(db.query);
    await store.put({
      business: "emoro",
      storeKey: "tamper",
      kind: "tax_invoice",
      filename: "a.pdf",
      contentType: "application/pdf",
      content: TAX,
      byteSize: TAX.byteLength,
      sha256: sha256PdfBytes(TAX),
    });
    await db.query(`UPDATE platform.invoice_send_attachment SET content = $1 WHERE store_key = 'tamper'`, [Buffer.from("%PDF-changed")]);
    await assert.rejects(() => store.get({ business: "emoro", storeKey: "tamper", kind: "tax_invoice" }));
    const verified = await readVerifiedDualAttachments({
      store,
      business: "emoro",
      storeKey: "tamper",
      taxSha256: sha256PdfBytes(TAX),
      companionSha256: sha256PdfBytes(COMPANION),
    });
    assert.equal(verified.ok, false);
    assert.equal(invoiceFamilyKey({ business: "emoro", invoiceId: "inv-1", invoiceNumber: "EMB_INV_1" }).includes("smtp"), false);
    assert.equal(A9B_MAX_REAL_SEND_ATTEMPTS, 4);
  } finally {
    await db.close();
  }
});

test("F34 stranded recovery, RFC Message-ID, provider id mismatch, and Stage 2 probe writes 0 rows", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1011");
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(sent.deliveryState, "accepted_unverified");
    await db.query(`UPDATE platform.email_outbox SET status = 'sending' WHERE id = $1::uuid`, [ready.queued.row!.id]);
    const missingRfc: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [{ id: "gmail-1" }] }; },
      async getMessage() {
        return {
          id: "gmail-1",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: sent.row!.reconciliationRef },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: `Tax Invoice ${ready.seeded.invoiceNumber}` },
            ],
          },
        };
      },
    };
    const missing = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      gmail: missingRfc,
      env: ENABLED,
    });
    assert.equal(missing.ok, false);

    await db.query(`UPDATE platform.email_outbox SET provider_message_id = 'other-id', status = 'unknown' WHERE id = $1::uuid`, [ready.queued.row!.id]);
    const mismatchClient: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [{ id: "gmail-1" }] }; },
      async getMessage() {
        return {
          id: "gmail-1",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: sent.row!.reconciliationRef },
              { name: "Message-ID", value: "<ok@mail.gmail.com>" },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: `Tax Invoice ${ready.seeded.invoiceNumber}` },
            ],
          },
        };
      },
    };
    const mismatch = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      gmail: mismatchClient,
      env: ENABLED,
    });
    assert.equal(mismatch.reason, "provider_message_id_mismatch");

    const before = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_outbox`);
    const probeEnv = {
      ...ENABLED,
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
    };
    const probeMeta: Record<string, { ref: string; from: string; subject: string; rfc: string }> = {
      "1a2bb3357f73c450": { ref: "oro-probe-9b2-20261228T055032Z-1c09b9d98e7c4a6d", from: "pat.z@orosvc.com", subject: "[ORO-9B2-HEADER-PROBE] Synthetic Header Retention Check", rfc: "<CAKFJc1YnLd12GDP1ebrKNPWirHAsaiTxX-qpOGePdmM_jp6ibQ@mail.gmail.com>" },
      "1a2bb577c4291bf1": { ref: "oro-probe-9b2-emoro-20261228T063001Z-1ebffa0874a439de", from: "Emoro Building <info.emoro@orosvc.com>", subject: "[ORO-9B2-BIZ-PROBE][EMORO] Synthetic Dual-PDF Send-As Check", rfc: "<CAKFJc1aH5N_V946vfJyEueq26W3n_91KHwq=5cJXnDo79_JL_g@mail.gmail.com>" },
      "1a2bb578627b89b2": { ref: "oro-probe-9b2-emporo-20261228T063004Z-699b747ca536dd4c", from: "Emporo Plumbing <info.emporo@orosvc.com>", subject: "[ORO-9B2-BIZ-PROBE][EMPORO] Synthetic Dual-PDF Send-As Check", rfc: "<CAKFJc1an2ME6zY0yamweV2KjxxgRMBVnSUtsXrv7tHyMrO+Wqg@mail.gmail.com>" },
    };
    const probeClient: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage(input) {
        const meta = probeMeta[input.id];
        return {
          id: input.id,
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: meta?.ref ?? "" },
              { name: "Message-ID", value: meta?.rfc ?? "" },
              { name: "From", value: meta?.from ?? "" },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: meta?.subject ?? "" },
            ],
          },
        };
      },
    };
    const omitted = await probeProductionGmailReadiness({ query: db.query, env: probeEnv, gmail: probeClient });
    assert.equal(omitted.overallOk, true);
    const arbitrary = await probeProductionGmailReadiness({ query: db.query, env: probeEnv, probeMessageId: "gmail-1", gmail: probeClient });
    assert.equal(arbitrary.reason, "probe_id_rejected");
    const probe = await probeProductionGmailReadiness({
      query: db.query,
      env: probeEnv,
      probeMessageId: "1a2bb3357f73c450",
      gmail: probeClient,
    });
    const after = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM platform.email_outbox`);
    assert.equal(probe.overallOk, true);
    assert.equal(probe.writes, 0);
    assert.equal(after[0]?.n, before[0]?.n);
  } finally {
    await db.close();
  }
});

test("F35 mismatched dispatch binding returns ownership_mismatch with 0 sends", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1035");
    const other = await seedInvoice(db, "TEST_INV_S1036");
    const transport = mockTransport();
    const mismatched = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      orgId: "oro",
      business: "emoro",
      invoiceId: other.invoiceId,
      rootInvoiceId: other.invoiceId,
      jobId: other.jobId,
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(mismatched.reason, "ownership_mismatch");
    assert.equal(transport.sends(), 0);
    const claimed = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [ready.queued.row!.id]);
    assert.equal(claimed[0]?.status, "queued");
    await db.query(
      `INSERT INTO platform.billing_docs (
         kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
         make_hook_used, created_by, note, sections
       ) VALUES ('invoice', 'emoro', $1, true, false, $2, '', 2, 'draft', 'general', false, 'stage1', $2, '{}'::jsonb)`,
      [ready.seeded.jobId, ready.seeded.invoiceNumber],
    );
    const ambiguous = await loadAuthoritativeInvoiceRecord({
      query: db.query,
      jobId: ready.seeded.jobId,
      invoiceNumber: ready.seeded.invoiceNumber,
    });
    assert.equal(ambiguous.ok, false);
    if (!ambiguous.ok) assert.equal(ambiguous.reason, "ambiguous_invoice_lookup");
  } finally {
    await db.close();
  }
});

test("F36 history query failure, multi-generation roots, and schema-ready errors fail closed", async () => {
  const db = await openStage1Pg();
  try {
    const failing = Object.assign(async () => {
      throw new Error("db down");
    }, {}) as typeof db.query;
    const history = await invoiceHasBlockingSendHistory({
      query: failing,
      jobId: "job",
      invoiceId: "inv",
      invoiceNumber: "TEST_INV_S1",
    });
    assert.equal(history.blocked, true);

    const r0 = await seedInvoice(db, "TEST_INV_S2000");
    const r1 = await seedInvoice(db, "TEST_INV_S2001", "emoro", { revision: 2, supersedesId: r0.invoiceId });
    const r2 = await seedInvoice(db, "TEST_INV_S2002", "emoro", { revision: 3, supersedesId: r1.invoiceId });
    const root = await resolveRootInvoiceId(db.query, r2.invoiceId);
    assert.equal(root.ok, true);
    if (root.ok) assert.equal(root.rootInvoiceId, r0.invoiceId);
    const legacy = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: r2.invoiceId,
      invoiceNumber: r2.invoiceNumber,
      rootInvoiceId: r0.invoiceId,
    });
    assert.equal(legacy.ok, true);
    const gmail = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: r0.invoiceId,
      invoiceNumber: r0.invoiceNumber,
      rootInvoiceId: r0.invoiceId,
      path: "gmail_api_https",
    });
    assert.equal(gmail.ok, false);

    await db.query(`UPDATE platform.billing_docs SET supersedes_id = $1::uuid WHERE id = $2::uuid`, [r2.invoiceId, r0.invoiceId]);
    const cycle = await resolveRootInvoiceId(db.query, r2.invoiceId);
    assert.equal(cycle.ok, false);

    const errorQuery = Object.assign(async () => {
      throw Object.assign(new Error("connection lost"), { code: "57P01" });
    }, {}) as typeof db.query;
    assert.equal(await detectStage1SchemaStatus(errorQuery), "error");
    const blocked = await claimLegacySmtpFamilySend({
      query: errorQuery,
      business: "emoro",
      invoiceId: r0.invoiceId,
      invoiceNumber: r0.invoiceNumber,
      rootInvoiceId: r0.invoiceId,
    });
    assert.equal(blocked.ok, false);
  } finally {
    await db.close();
  }
});

test("F37 revoke during getProfile aborts with 0 POSTs and beforePost CAS has one winner", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1037");
    await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: {
        async prepare() {
          await revokeInvoiceSendApproval({ query: db.query, approvalId: ready.approval.id });
          return { ok: true as const };
        },
        async send(_message, ctx) {
          const gate = await ctx.beforePost();
          if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
          throw new Error("post_should_not_run");
        },
      },
      allowStage1MockSynthetic: true,
}).then((result) => {
      assert.equal(result.reason, "approval_revoked");
    });
    const stamped = await db.query<{ http_post_started_at: string | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier WHERE invoice_id = $1`,
      [ready.seeded.invoiceId],
    );
    assert.equal(stamped[0]?.http_post_started_at ?? null, null);

    clearProductionGmailTokenCache();
    let posts = 0;
    const real = await sendProductionGmailMessage({
      env: ENABLED,
      message: {
        from: productionSendAs("emoro").header,
        to: "zhuyubskl@gmail.com",
        subject: "probe",
        text: "body",
        rfcMessageId: "<prod-1@orosvc.com>",
        reconciliationRef: "oro-outbox:1",
        attachments: [
          { filename: "a.pdf", contentType: "application/pdf", content: TAX, sha256: sha256PdfBytes(TAX), byteSize: TAX.byteLength },
        ],
      },
      fetchImpl: async (url) => {
        if (String(url).includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200 });
        }
        if (String(url).includes("/profile")) {
          return new Response(JSON.stringify({ emailAddress: "pat.z@orosvc.com" }), { status: 200, headers: { "content-type": "application/json" } });
        }
        posts += 1;
        return new Response(JSON.stringify({ id: "x" }), { status: 200, headers: { "content-type": "application/json" } });
      },
      beforePost: async () => ({ ok: false, reason: "approval_revoked" }),
    });
    assert.equal(real.ok, false);
    assert.equal(posts, 0);
  } finally {
    await db.close();
  }
});

test("F38 malformed RFC Message-ID and missing barrier cannot confirm sent", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1038");
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    const badRfc: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [{ id: "gmail-bad" }] }; },
      async getMessage() {
        return {
          id: "gmail-bad",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: sent.row!.reconciliationRef },
              { name: "Message-ID", value: "not-an-rfc-id" },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: `Tax Invoice ${ready.seeded.invoiceNumber}` },
            ],
          },
        };
      },
    };
    const rejected = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      gmail: badRfc,
      env: ENABLED,
    });
    assert.equal(rejected.ok, false);
    await db.query(`DELETE FROM platform.invoice_send_family_barrier WHERE invoice_id = $1`, [ready.seeded.invoiceId]);
    const missingBarrier = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      gmail: badRfc,
      env: ENABLED,
    });
    assert.equal(missingBarrier.reason, "family_barrier_missing");
    const noSchema = await openIsolatedPg();
    try {
      const readiness = await probeProductionGmailReadiness({
        query: noSchema.query,
        env: { ...ENABLED, INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: undefined },
        probeMessageId: "1a2bb3357f73c450",
        gmail: badRfc,
      });
      assert.equal(readiness.overallOk, false);
    } finally {
      await noSchema.close();
    }
  } finally {
    await db.close();
  }
});

test("F39 TEST_INV name without is_test is rejected and dispatch rechecks recipient flags", async () => {
  const db = await openStage1Pg();
  try {
    const seeded = await seedInvoice(db, "TEST_INV_999");
    await db.query(`UPDATE platform.billing_docs SET is_test = false WHERE id = $1::uuid`, [seeded.invoiceId]);
    const source = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      allowStage1MockSynthetic: true,
    });
    assert.equal(source.ok, false);
    if (!source.ok) assert.equal(source.reason, "synthetic_record_required");

    const ready = await enqueueAndReady(db, "TEST_INV_S1039");
    await db.query(`UPDATE platform.invoice_send_approval SET to_header = 'pm@example.com' WHERE id = $1::uuid`, [ready.approval.id]);
    const transport = mockTransport();
    const mutated = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(mutated.ok, false);
    assert.equal(transport.sends(), 0);

    const flow = await enqueueAndReady(db, "TEST_INV_S1049");
    const canceled = await cancelProductionGmailSend({
      query: db.query,
      outboxId: flow.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      business: "emoro",
      invoiceId: flow.seeded.invoiceId,
      now: flow.queuedAt,
    });
    assert.equal(canceled.ok, true);
    const due = await enqueueAndReady(db, "TEST_INV_S1050");
    const dispatched = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: due.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(due.queuedAt),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(dispatched.deliveryState, "accepted_unverified");
  } finally {
    await db.close();
  }
});

test("F35 route rejects mismatched outbox binding with 0 sends and 0 claims", async () => {
  const db = await openStage1Pg();
  const previousAllow = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1051");
    const other = await seedInvoice(db, "TEST_INV_S1052");
    const transport = mockTransport();
    const response = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: transport.transport,
      body: {
        mode: "dispatch",
        jobId: other.jobId,
        invoiceNumber: other.invoiceNumber,
        outboxId: ready.queued.row!.id,
        approvalId: ready.approval.id,
      },
    });
    assert.equal(response.status, 403);
    const payload = await response.json() as { reason?: string };
    assert.equal(payload.reason, "ownership_mismatch");
    assert.equal(transport.sends(), 0);
    const claimed = await db.query<{ status: string; claimed_at: string | null }>(
      `SELECT status, claimed_at FROM platform.email_outbox WHERE id = $1::uuid`,
      [ready.queued.row!.id],
    );
    assert.equal(claimed[0]?.status, "queued");
    assert.equal(claimed[0]?.claimed_at, null);
  } finally {
    if (previousAllow === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previousAllow;
    await db.close();
  }
});

test("F37 real transport revokes during getProfile with 0 POSTs and CAS race has one winner", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueuePinnedEmoro(db);
    clearProductionGmailTokenCache();
    let posts = 0;
    const revoked = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      fetchImpl: async (url) => {
        if (String(url).includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200 });
        }
        if (String(url).includes("/profile")) {
          await revokeInvoiceSendApproval({ query: db.query, approvalId: ready.approval.id });
          return new Response(JSON.stringify({ emailAddress: "pat.z@orosvc.com" }), { status: 200, headers: { "content-type": "application/json" } });
        }
        posts += 1;
        return new Response(JSON.stringify({ id: "should-not-post", threadId: "t" }), { status: 200, headers: { "content-type": "application/json" } });
      },
      allowStage1MockSynthetic: true,
});
    assert.equal(revoked.reason, "approval_revoked");
    assert.equal(posts, 0);
    const stamped = await db.query<{ http_post_started_at: string | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier WHERE invoice_id = $1`,
      [ready.seeded.invoiceId],
    );
    assert.equal(stamped[0]?.http_post_started_at ?? null, null);

    const race = await enqueueAndReady(db, "TEST_INV_S1054");
    const transport = mockTransport();
    const [dispatchResult, revokeResult] = await Promise.all([
      dispatchProductionGmailSend({
        query: db.query,
        outboxId: race.queued.row!.id,
        actorEmail: "pat.z@orosvc.com",
        env: ENABLED,
        now: afterUndo(race.queuedAt),
        transport: {
          async prepare() { return { ok: true as const }; },
          async send(message, ctx) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return transport.transport.send(message, ctx);
          },
        },
        allowStage1MockSynthetic: true,
}),
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return revokeInvoiceSendApproval({ query: db.query, approvalId: race.approval.id });
      })(),
    ]);
    const raceStamp = await db.query<{ http_post_started_at: string | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier WHERE invoice_id = $1`,
      [race.seeded.invoiceId],
    );
    const started = Boolean(raceStamp[0]?.http_post_started_at);
    if (started) {
      assert.equal(transport.sends(), 1);
    } else {
      assert.equal(transport.sends(), 0);
      assert.equal(dispatchResult.ok, false);
      assert.equal(revokeResult, true);
    }
  } finally {
    await db.close();
  }
});

test("F39 route publish approve enqueue undo cancel and due dispatch", async () => {
  const db = await openStage1Pg();
  const previousAllow = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    const fixtures = await buildStage2cFixtures();
    const emoro = fixtures.find((item) => item.invoiceNumber === "TEST_INV_S901")!;
    const emporo = fixtures.find((item) => item.invoiceNumber === "TEST_INV_S902")!;
    async function seedPinned(fixture: typeof emoro) {
      await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1,$2,$3,'has_contact','Cancelled')`, [fixture.jobId, fixture.business, fixture.invoiceNumber]);
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice',$1,$2,true,false,$3,'',1,'issued','general',false,'stage1',$3,'{}'::jsonb) RETURNING id::text AS id`,
        [fixture.business, fixture.jobId, fixture.invoiceNumber],
      );
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
         VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
        [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
      );
      await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [fixture.notionId]);
      const published = await publishAuthoritativeInvoicePdfs({
        query: db.query, business: fixture.business, invoiceId: inserted[0]!.id, invoiceNumber: fixture.invoiceNumber, liveVersion: "1", taxPdf: fixture.taxPdf, companionPdf: fixture.companionPdf,
      });
      assert.equal(published.ok, true);
      return { invoiceId: inserted[0]!.id, jobId: fixture.jobId, notionId: fixture.notionId, invoiceNumber: fixture.invoiceNumber, business: fixture.business };
    }
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    await writeLiveSendGate({ query: db.query, business: "emporo", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const seeded = await seedPinned(emoro);
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const approved = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      body: { mode: "approve", jobId: seeded.jobId, invoiceNumber: seeded.invoiceNumber },
    });
    assert.equal(approved.status, 200);
    const approvalBody = await approved.json() as { approvalId: string };
    const queuedAt = new Date();
    const queued = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      now: queuedAt,
      body: { mode: "enqueue", jobId: seeded.jobId, invoiceNumber: seeded.invoiceNumber, approvalId: approvalBody.approvalId },
    });
    assert.equal(queued.status, 200);
    const queuedBody = await queued.json() as { row?: { id: string } };
    const canceled = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      now: queuedAt,
      body: { mode: "cancel", jobId: seeded.jobId, invoiceNumber: seeded.invoiceNumber, outboxId: queuedBody.row?.id },
    });
    assert.equal(canceled.status, 200);

    const dueSeed = await seedPinned(emporo);
    const dueApprove = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      body: { mode: "approve", jobId: dueSeed.jobId, invoiceNumber: dueSeed.invoiceNumber },
    });
    const dueApproval = await dueApprove.json() as { approvalId: string };
    const dueQueuedAt = new Date();
    const dueQueued = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      now: dueQueuedAt,
      body: { mode: "enqueue", jobId: dueSeed.jobId, invoiceNumber: dueSeed.invoiceNumber, approvalId: dueApproval.approvalId },
    });
    const dueBody = await dueQueued.json() as { row?: { id: string } };
    const transport = mockTransport();
    const dispatched = await handleInvoiceGmailRequest({
      session,
      query: db.query,
      env: ENABLED,
      now: afterUndo(dueQueuedAt),
      transport: transport.transport,
      body: { mode: "dispatch", jobId: dueSeed.jobId, invoiceNumber: dueSeed.invoiceNumber, outboxId: dueBody.row?.id },
    });
    const dispatchedBody = await dispatched.json() as { deliveryState?: string };
    assert.equal(dispatchedBody.deliveryState, "accepted_unverified");
    assert.equal(transport.sends(), 1);
  } finally {
    if (previousAllow === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previousAllow;
    await db.close();
  }
});

test("F40 clean pre-POST failure releases the barrier and a fresh approval can re-enter", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1040");
    await db.query(
      `UPDATE platform.invoice_send_attachment SET content = $2, sha256 = $3
        WHERE store_key = $1 AND kind = 'companion'`,
      [ready.approval.id, Buffer.from("%PDF-tampered-companion"), sha256PdfBytes(Buffer.from("%PDF-tampered-companion"))],
    );
    const failed = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(failed.status, "failed");
    const audit = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [ready.queued.row!.id]);
    assert.equal(audit[0]?.status, "failed");
    const consumed = await db.query<{ consumed_at: string | null }>(`SELECT consumed_at FROM platform.invoice_send_approval WHERE id = $1::uuid`, [ready.approval.id]);
    assert.ok(consumed[0]?.consumed_at);
    const barrier = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.equal(barrier, null);

    const republished = await publishAuthoritativeInvoicePdfs({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      liveVersion: "1",
      taxPdf: TAX,
      companionPdf: COMPANION,
    });
    assert.equal(republished.ok, true);
    const fresh = await approve(db, ready.seeded);
    const queuedAt = new Date();
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: fresh.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: ready.seeded.jobId,
      env: ENABLED,
      now: queuedAt,
      allowStage1MockSynthetic: true,
});
    assert.equal(queued.ok, true, queued.reason);
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(queuedAt),
      transport: mockTransport().transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(sent.deliveryState, "accepted_unverified");

    const profileReady = await enqueuePinnedEmoro(db);
    const profileFail = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: profileReady.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(profileReady.queuedAt),
      fetchImpl: async (url) => {
        if (String(url).includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200 });
        }
        return new Response(JSON.stringify({ emailAddress: "other@orosvc.com" }), { status: 200, headers: { "content-type": "application/json" } });
      },
      allowStage1MockSynthetic: true,
});
    assert.equal(profileFail.status, "failed");
    assert.equal(await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: profileReady.seeded.invoiceId,
      invoiceNumber: profileReady.seeded.invoiceNumber,
      rootInvoiceId: profileReady.seeded.invoiceId,
    }), null);

    const prepareReady = await enqueueAndReady(db, "TEST_INV_S1042");
    const prepareFail = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: prepareReady.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(prepareReady.queuedAt),
      transport: {
        async prepare() { return { ok: false as const, reason: "mock_prepare_failed" }; },
        async send() { throw new Error("send_should_not_run"); },
      },
      allowStage1MockSynthetic: true,
});
    assert.equal(prepareFail.reason, "mock_prepare_failed");
    assert.equal(await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: prepareReady.seeded.invoiceId,
      invoiceNumber: prepareReady.seeded.invoiceNumber,
      rootInvoiceId: prepareReady.seeded.invoiceId,
    }), null);
  } finally {
    await db.close();
  }
});

test("F40 unknown outcomes keep Gmail and legacy SMTP blocked, and beforePost rejects org mismatch", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1043");
    const lost = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: ready.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(ready.queuedAt),
      transport: mockTransport(async () => ({ ok: false, timeout: true, error: "gmail_send_timeout" })).transport,
      allowStage1MockSynthetic: true,
});
    assert.equal(lost.status, "unknown");
    const restarted = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.equal(restarted?.state, "unknown");
    const gmailRetry = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: (await approve(db, ready.seeded)).id,
      actorEmail: "pat.z@orosvc.com",
      jobId: ready.seeded.jobId,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(gmailRetry.ok, false);
    const legacy = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.equal(legacy.ok, false);

    const bound = await enqueueAndReady(db, "TEST_INV_S1044");
    const transport = mockTransport();
    setProductionLiveGateTestHook(async () => {
      await db.query(`UPDATE platform.email_outbox SET org_id = 'other' WHERE id = $1::uuid`, [bound.queued.row!.id]);
    });
    const mismatched = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: bound.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: afterUndo(bound.queuedAt),
      transport: transport.transport,
      allowStage1MockSynthetic: true,
});
    setProductionLiveGateTestHook(null);
    assert.equal(mismatched.ok, false);
    assert.equal(transport.sends(), 0);
    const stamp = await db.query<{ http_post_started_at: string | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier WHERE invoice_id = $1`,
      [bound.seeded.invoiceId],
    );
    assert.equal(stamp[0]?.http_post_started_at ?? null, null);
  } finally {
    setProductionLiveGateTestHook(null);
    await db.close();
  }
});

test("F41 Stage 2 requires all three fixed probes and atomic liveVersion PDF binding", async () => {
  const db = await openStage1Pg();
  try {
    const probeEnv = {
      ...ENABLED,
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: undefined,
      INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
    };
    const incomplete: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage(input) {
        return {
          id: input.id,
          labelIds: input.id === "1a2bb3357f73c450" ? ["SENT"] : [],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: input.id === "1a2bb3357f73c450" ? "oro-probe-9b2-20261228T055032Z-1c09b9d98e7c4a6d" : "" },
              { name: "Message-ID", value: "<CAKFJc1YnLd12GDP1ebrKNPWirHAsaiTxX-qpOGePdmM_jp6ibQ@mail.gmail.com>" },
              { name: "From", value: "pat.z@orosvc.com" },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: "[ORO-9B2-HEADER-PROBE] Synthetic Header Retention Check" },
            ],
          },
        };
      },
    };
    const single = await probeProductionGmailReadiness({
      query: db.query,
      env: probeEnv,
      probeMessageId: "1a2bb3357f73c450",
      gmail: incomplete,
    });
    assert.equal(single.overallOk, false);

    const seeded = await seedInvoice(db, "TEST_INV_S1045");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET lifecycle_version = 2 WHERE notion_id = $1`, [seeded.notionId]);
    await db.query(`UPDATE platform.billing_docs SET revision = 2 WHERE id = $1::uuid`, [seeded.invoiceId]);
    const stale = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "version_mismatch");
    const rebound = await publishAuthoritativeInvoicePdfs({
      query: db.query,
      business: "emoro",
      invoiceId: seeded.invoiceId,
      invoiceNumber: seeded.invoiceNumber,
      liveVersion: "2",
      taxPdf: TAX,
      companionPdf: COMPANION,
    });
    assert.equal(rebound.ok, true);
    const source = await loadAuthoritativeInvoiceSource({
      query: db.query,
      jobId: seeded.jobId,
      invoiceNumber: seeded.invoiceNumber,
      env: ENABLED,
      allowStage1MockSynthetic: true,
    });
    assert.equal(source.ok, true);
    if (source.ok) assert.equal(source.source.liveVersion, "2");
  } finally {
    await db.close();
  }
});

test("F40 mismatched clean-failure CAS rolls back and stamped barriers cannot be released", async () => {
  const db = await openStage1Pg();
  try {
    const ready = await enqueueAndReady(db, "TEST_INV_S1046");
    const claimToken = "claim-f40-mismatch";
    await db.query(
      `UPDATE platform.email_outbox
          SET status = 'sending', claimed_at = now(), claim_token = $2
        WHERE id = $1::uuid`,
      [ready.queued.row!.id, claimToken],
    );
    const barrier = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.ok(barrier);
    await db.query(
      `UPDATE platform.invoice_send_family_barrier
          SET state = 'in_flight', outbox_id = $2::uuid
        WHERE family_key = $1`,
      [barrier!.familyKey, ready.queued.row!.id],
    );
    await assert.rejects(() => failCleanPrePost({
      query: db.query,
      outbox: { ...ready.queued.row!, orgId: "oro", business: "emoro", status: "sending" },
      claimToken: "wrong-claim",
      barrier: { familyKey: barrier!.familyKey, claimToken: barrier!.claimToken },
      reason: "mime_failed",
      now: new Date(),
    }));
    const stillSending = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [ready.queued.row!.id]);
    assert.equal(stillSending[0]?.status, "sending");
    const blocked = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.equal(blocked?.state, "in_flight");

    await db.query(
      `UPDATE platform.invoice_send_family_barrier SET http_post_started_at = now() WHERE family_key = $1`,
      [barrier!.familyKey],
    );
    await assert.rejects(() => failCleanPrePost({
      query: db.query,
      outbox: { ...ready.queued.row!, orgId: "oro", business: "emoro", status: "sending" },
      claimToken,
      barrier: { familyKey: barrier!.familyKey, claimToken: barrier!.claimToken },
      reason: "mime_failed",
      now: new Date(),
    }));
    const stamped = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: ready.seeded.invoiceId,
      invoiceNumber: ready.seeded.invoiceNumber,
      rootInvoiceId: ready.seeded.invoiceId,
    });
    assert.ok(stamped);
    const stampRow = await db.query<{ http_post_started_at: string | null }>(
      `SELECT http_post_started_at FROM platform.invoice_send_family_barrier WHERE family_key = $1`,
      [barrier!.familyKey],
    );
    assert.ok(stampRow[0]?.http_post_started_at);

    const queued = await enqueueAndReady(db, "TEST_INV_S1047");
    const queuedBarrier = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: queued.seeded.invoiceId,
      invoiceNumber: queued.seeded.invoiceNumber,
      rootInvoiceId: queued.seeded.invoiceId,
    });
    await db.query(
      `UPDATE platform.invoice_send_family_barrier SET http_post_started_at = now() WHERE family_key = $1`,
      [queuedBarrier!.familyKey],
    );
    const canceled = await cancelProductionGmailSend({
      query: db.query,
      outboxId: queued.queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      business: "emoro",
      invoiceId: queued.seeded.invoiceId,
      now: queued.queuedAt,
    });
    assert.equal(canceled.ok, false);
    const stillQueued = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [queued.queued.row!.id]);
    assert.equal(stillQueued[0]?.status, "queued");
    const stillBlocked = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: queued.seeded.invoiceId,
      invoiceNumber: queued.seeded.invoiceNumber,
      rootInvoiceId: queued.seeded.invoiceId,
    });
    assert.ok(stillBlocked);
  } finally {
    await db.close();
  }
});



