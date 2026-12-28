import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { buildStage2cFixtures, buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { writeLiveSendGate, closeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { enqueueProductionGmailSend, dispatchProductionGmailSend, recoverUnknownProductionSend } from "@/lib/platform/gmail-production/production-send";
import { voidNeverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { planSha256ForSessionFixtures, runControlledSessionSeed } from "@/lib/platform/gmail-production/session-recovery";
import { writeSessionSendGate } from "@/lib/platform/gmail-production/session-gate";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { closeBothBrandsOnFatalSend } from "@/lib/platform/gmail-production/watchdog";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";

const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openPg(with069: boolean) {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  if (with069) await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedLegacy(db: Awaited<ReturnType<typeof openPg>>) {
  for (const fixture of await buildStage2cFixtures()) {
    await db.query(
      `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1,$2,$3,'has_contact','Cancelled', true)`,
      [fixture.jobId, fixture.business, fixture.invoiceNumber],
    );
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
       VALUES ('invoice',$1,$2,true,false,$3,'',1,'issued','general',false,'recovery',$3,'{}'::jsonb) RETURNING id::text AS id`,
      [fixture.business, fixture.jobId, fixture.invoiceNumber],
    );
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
       VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
      [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
    );
    await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [fixture.notionId]);
    const published = await publishAuthoritativeInvoicePdfs({
      query: db.query,
      business: fixture.business,
      invoiceId: inserted[0]!.id,
      invoiceNumber: fixture.invoiceNumber,
      liveVersion: "1",
      taxPdf: fixture.taxPdf,
      companionPdf: fixture.companionPdf,
    });
    assert.equal(published.ok, true);
  }
}

function mockTransport() {
  return {
    async send(_message: unknown, ctx: { beforePost: () => Promise<{ ok: true } | { ok: false; reason: string }> }) {
      const gate = await ctx.beforePost();
      if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
      return { ok: true as const, providerMessageId: "gmail-session-1", threadId: "t1", httpStatus: 200 };
    },
  };
}

function reconcileClient(row: { id: string; reconciliationRef: string }): GmailReconcileClient {
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() { return { messages: [{ id: "gmail-session-1" }], nextPageToken: null, resultSizeEstimate: 1 }; },
    async getMessage() {
      return {
        id: "gmail-session-1",
        threadId: "t1",
        labelIds: ["SENT"],
        internalDate: String(Date.now()),
        payload: {
          headers: [
            { name: EMAIL_OUTBOX_REF_HEADER, value: row.reconciliationRef },
            { name: "Message-ID", value: "<prod-session@orosvc.com>" },
            { name: "From", value: productionSendAs("emoro").header },
            { name: "To", value: "zhuyubskl@gmail.com" },
            { name: "Subject", value: "[SYNTHETIC PROBE] Tax Invoice TEST_INV_S921" },
          ],
        },
      };
    },
  };
}

test("post-abort queued S901 can be voided without deleting history, then a new session can lock back", async () => {
  const db = await openPg(true);
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedLegacy(db);
    const emoro = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S901")!;
    const deadline = new Date(Date.now() + 14 * 60_000);
    assert.equal((await writeLiveSendGate({
      query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: deadline,
    })).ok, true);
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const approved = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber },
    });
    assert.equal(approved.status, 200);
    const approvalBody = await approved.json() as { approvalId: string };
    const docs = await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`);
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approvalBody.approvalId,
      actorEmail: "pat.z@orosvc.com",
      jobId: emoro.jobId,
      env: ENABLED,
    });
    assert.equal(queued.ok, true, queued.reason);
    await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "stage2-backup-close-only" });
    const aborted = await db.query<{ status: string; attempt_count: number; provider_message_id: string }>(
      `SELECT status, attempt_count, provider_message_id FROM platform.email_outbox WHERE id = $1::uuid`,
      [queued.row!.id],
    );
    assert.equal(aborted[0]?.status, "queued");
    assert.equal(aborted[0]?.attempt_count, 0);

    const blockedSeed = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "recovery-run-1",
      actor: "pat.z@orosvc.com",
      approvalSha256: "a".repeat(64),
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures()),
    });
    assert.equal(blockedSeed.ok, false);
    assert.equal(blockedSeed.reason, "legacy_queued_void_required");

    const rejected = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      actor: "pat.z@orosvc.com",
      authorized: true,
    });
    assert.equal(rejected.ok, true, rejected.reason);
    const preserved = await db.query<{ status: string; last_error: string }>(
      `SELECT status, last_error FROM platform.email_outbox WHERE id = $1::uuid`,
      [queued.row!.id],
    );
    assert.equal(preserved[0]?.status, "canceled");
    const barrier = await db.query<{ state: string }>(
      `SELECT state FROM platform.invoice_send_family_barrier WHERE invoice_number = 'TEST_INV_S901'`,
    );
    assert.equal(barrier[0]?.state, "canceled");
    const gates = await db.query<{ revoked: boolean; send_enabled: boolean }>(
      `SELECT revoked, send_enabled FROM platform.invoice_gmail_send_gate`,
    );
    assert.equal(gates.every((row) => row.revoked === true && row.send_enabled === false), true);
    const approvals = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoice_send_approval WHERE invoice_number = 'TEST_INV_S901'`);
    assert.equal(approvals[0]?.n, "1");

    await db.query(`UPDATE platform.email_outbox SET status = 'unknown', attempt_count = 1 WHERE id = $1::uuid`, [queued.row!.id]);
    const failClosed = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      actor: "pat.z@orosvc.com",
      authorized: true,
    });
    assert.equal(failClosed.ok, false);
    await db.query(`UPDATE platform.email_outbox SET status = 'canceled', attempt_count = 0 WHERE id = $1::uuid`, [queued.row!.id]);

    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "recovery-run-1",
      actor: "pat.z@orosvc.com",
      approvalSha256: "a".repeat(64),
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures()),
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const sessionFixture = (await buildStage2cdSessionFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S921")!;
    const opened = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
    const sessionApprove = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED,
      body: { mode: "approve", jobId: sessionFixture.jobId, invoiceNumber: sessionFixture.invoiceNumber, sessionId: seeded.sessionId },
    });
    assert.equal(sessionApprove.status, 200, JSON.stringify(await sessionApprove.clone().json()));
    const sessionApproval = await sessionApprove.json() as { approvalId: string };
    const sessionQueued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: sessionApproval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      jobId: sessionFixture.jobId,
      env: ENABLED,
    });
    assert.equal(sessionQueued.ok, true, sessionQueued.reason);
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: sessionQueued.row!.id,
      approvalId: sessionApproval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      orgId: "oro",
      business: "emoro",
      jobId: sessionFixture.jobId,
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: mockTransport(),
    });
    assert.equal(sent.reason, "accepted_but_unverified", sent.reason);
    const recovered = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: sessionQueued.row!.id,
      gmail: reconcileClient(sessionQueued.row!),
      actorEmail: "pat.z@orosvc.com",
      business: "emoro",
      env: ENABLED,
    });
    assert.equal(recovered.ok, true, recovered.reason);
    assert.equal(recovered.deliveryState, "sent_confirmed");
    const closed = await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "session-lockback" });
    assert.equal(closed.ok, true);
    const sessionGate = await db.query<{ revoked: boolean; send_enabled: boolean }>(
      `SELECT revoked, send_enabled FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid AND business = 'emoro'`,
      [seeded.sessionId],
    );
    assert.equal(sessionGate[0]?.revoked, true);
    const reopen = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(reopen.ok, false);
    const legacyStill = await db.query<{ revoked: boolean }>(`SELECT revoked FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
    assert.equal(legacyStill[0]?.revoked, true);
    const leftoverDocs = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`);
    assert.equal(leftoverDocs[0]?.n, "1");
    void docs;
    void closeLiveSendGate;
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("customer send path stays isolated while CUSTOMER_SEND remains off", async () => {
  const db = await openPg(true);
  try {
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-real', 'emoro', 'Real job', 'has_contact', 'In Progress')`);
    await db.query(
      `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
       VALUES ('invoice', 'emoro', 'job-real', false, false, 'EMB_INV_0001', '', 1, 'issued', 'general', false, 'real', 'EMB_INV_0001', '{}'::jsonb)`,
    );
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
       VALUES ('real-1', 'emoro', 'EMB_INV_0001', 'job-real', 'Draft', 'general', 100.00, 'issued', 'not_sent', false)`,
    );
    await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ('real-1','auto_mapped',1,'Draft')`);
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const previous = process.env.INTERNAL_ALLOWED_EMAILS;
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
    const denied = await handleInvoiceGmailRequest({
      session, query: db.query, env: { ...ENABLED, INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED: undefined },
      body: { mode: "approve", jobId: "job-real", invoiceNumber: "EMB_INV_0001" },
    });
    const deniedBody = await denied.json() as { ok?: boolean; reason?: string };
    assert.equal(deniedBody.ok, false);
    assert.equal(denied.status === 409 || denied.status === 403, true, `${denied.status} ${deniedBody.reason}`);
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
  } finally {
    await db.close();
  }
});

test("069 applies cleanly on post-068 aborted schema without rewriting 068", async () => {
  const db = await openPg(false);
  try {
    await seedLegacy(db);
    await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
    const tables = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM unnest(ARRAY['invoice_gmail_controlled_session','invoice_gmail_session_gate','invoice_gmail_void_audit']) AS t(name)
        WHERE to_regclass('platform.' || t.name) IS NOT NULL`,
    );
    assert.equal(tables[0]?.n, "3");
    const sql068 = readFileSync(new URL("../db/migrations/068_phase9b2_stage1_production_gmail.sql", import.meta.url), "utf8");
    assert.equal(sql068.includes("invoice_gmail_controlled_session"), false);
  } finally {
    await db.close();
  }
});
