import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { authorizeControlledSend, bindSessionDeployment } from "@/lib/platform/gmail-production/admission";
import { d3Manifest, readyControlPlane } from "./stage2cd-evidence";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { LEGACY_ABORTED_S901_APPROVAL_ID, LEGACY_ABORTED_S901_OUTBOX_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { closeBothBrandsOnFatalSend, runBackupCloseOnlyLockback, runOnlineAutoLockbackWatchdog } from "@/lib/platform/gmail-production/watchdog";
import { assertMigrationChecksumIntegrity, PRODUCTION_SCHEMA_MIGRATION_WHITELIST } from "@/lib/platform/gmail-production/production-safe-entry";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";

const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
  STAGE2CD_DEPLOYMENT_ANCHOR: "isolated-admission-anchor",
  STAGE2CD_CODE_SHA: "ab".repeat(20),
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

const ADMISSION_CODE_SHA = "ab".repeat(20);
const ADMISSION_ANCHOR = "isolated-admission-anchor";
function admissionFields(label: string) {
  const approvalBytes = Buffer.from(label);
  return {
    approvalBytes,
    approvalSha256: createHash("sha256").update(approvalBytes).digest("hex"),
    windowStart: new Date(Date.now() - 60_000).toISOString(),
    windowEnd: new Date(Date.now() + 60 * 60_000).toISOString(),
    codeSha: ADMISSION_CODE_SHA,
    deploymentAnchor: ADMISSION_ANCHOR,
  };
}

async function openPg(with069: boolean) {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  if (with069) {
    await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
    await db.query(migrationSql("070_phase9b2_stage2cd_production_admission.sql"));
    await db.query(
      `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
       VALUES ($1, $2, 'isolated-test', '069'), ($3, $4, 'isolated-test', '070')
       ON CONFLICT (migration_id) DO NOTHING`,
      [
        "069_phase9b2_stage2cd_session_recovery.sql",
        computeMigrationChecksum(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url))),
        "070_phase9b2_stage2cd_production_admission.sql",
        computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url))),
      ],
    );
  }
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedPinnedAbort(db: Awaited<ReturnType<typeof openPg>>) {
  await seedLegacy(db);
  const emoro = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S901")!;
  const docs = await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`);
  const invoiceId = docs[0]!.id;
  const familyKey = invoiceFamilyKey({
    orgId: "oro",
    business: "emoro",
    invoiceId,
    invoiceNumber: "TEST_INV_S901",
    rootInvoiceId: invoiceId,
  });
  await db.query(
    `INSERT INTO platform.invoice_send_approval (
       id, org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
       tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, subject, body_sha256, expires_at,
       consumed_at, consumed_by, authorized_by, body_text, send_mode, notion_id, root_invoice_id
     ) VALUES ($1::uuid, 'oro', 'emoro', $2, $3, 'TEST_INV_S901', '1', '', $4, $5, $6, 'zhuyubskl@gmail.com',
       '[SYNTHETIC PROBE] Tax Invoice TEST_INV_S901', $7, clock_timestamp() - interval '1 hour',
       clock_timestamp() - interval '50 minutes', 'pat.z@orosvc.com', 'pat.z@orosvc.com',
       'Synthetic supervised production probe for TEST_INV_S901.', 'synthetic_probe', $8, $3)`,
    [
      LEGACY_ABORTED_S901_APPROVAL_ID,
      familyKey,
      invoiceId,
      emoro.taxSha256,
      emoro.companionSha256,
      productionSendAs("emoro").header,
      bodySha256("Synthetic supervised production probe for TEST_INV_S901."),
      emoro.notionId,
    ],
  );
  await db.query(
    `INSERT INTO platform.email_outbox (
       id, org_id, business, job_id, invoice_id, channel, idempotency_key, status, scheduled_send_at,
       attempt_count, payload, transport
     ) VALUES ($1::uuid, 'oro', 'emoro', $2, $3, 'tax_invoice', $4, 'queued', clock_timestamp() - interval '20 minutes',
       0, $5::jsonb, 'gmail_api_https')`,
    [
      LEGACY_ABORTED_S901_OUTBOX_ID,
      emoro.jobId,
      invoiceId,
      `oro:emoro:gmail-prod:${invoiceId}:TEST_INV_S901::${LEGACY_ABORTED_S901_APPROVAL_ID}`,
      JSON.stringify({
        productionGmail: true,
        approvalId: LEGACY_ABORTED_S901_APPROVAL_ID,
        invoiceNumber: "TEST_INV_S901",
        rootInvoiceId: invoiceId,
      }),
    ],
  );
  await db.query(
    `INSERT INTO platform.invoice_send_family_barrier (
       org_id, business, family_key, base_family_key, invoice_id, invoice_number, root_invoice_id, revision_key,
       state, path, claim_token, claimed_at, outbox_id, last_error
     ) VALUES ('oro', 'emoro', $1, $1, $2, 'TEST_INV_S901', $2, '', 'claimed', 'gmail_api_https', $3, clock_timestamp(), $4::uuid, '')`,
    [familyKey, invoiceId, "claim-s901-abort", LEGACY_ABORTED_S901_OUTBOX_ID],
  );
  await db.query(
    `INSERT INTO platform.invoice_gmail_send_attempt_ledger (
       org_id, business, family_key, outbox_id, claim_token, attempt_no, path
     ) VALUES ('oro', 'emoro', $1, $2::uuid, $3, 1, 'gmail_api_https')`,
    [familyKey, LEGACY_ABORTED_S901_OUTBOX_ID, "claim-s901-abort"],
  );
  await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "stage2-backup-close-only" });
  return { emoro, invoiceId };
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

function reconcileClient(row: { id: string; reconciliationRef: string; invoiceNumber?: string; business?: "emoro" | "emporo" }): GmailReconcileClient {
  const business = row.business ?? "emoro";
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
            { name: "From", value: productionSendAs(business).header },
            { name: "To", value: "zhuyubskl@gmail.com" },
            { name: "Subject", value: `[SYNTHETIC PROBE] Tax Invoice ${row.invoiceNumber ?? ""}` },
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
    const { emoro } = await seedPinnedAbort(db);
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const docs = await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`);
    const aborted = await db.query<{ status: string; attempt_count: number; provider_message_id: string }>(
      `SELECT status, attempt_count, provider_message_id FROM platform.email_outbox WHERE id = $1::uuid`,
      [LEGACY_ABORTED_S901_OUTBOX_ID],
    );
    assert.equal(aborted[0]?.status, "queued");
    assert.equal(aborted[0]?.attempt_count, 0);

    const blockedSeed = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "recovery-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("recovery-run-1")),
      ...admissionFields("recovery-run-1"),
    });
    assert.equal(blockedSeed.ok, false);
    assert.equal(blockedSeed.reason, "legacy_queued_void_required");

    const rejected = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      actor: "pat.z@orosvc.com",
      authorized: true,
      ...admissionFields("legacy-void-1"),
    });
    assert.equal(rejected.ok, true, rejected.reason);
    const preserved = await db.query<{ status: string; last_error: string }>(
      `SELECT status, last_error FROM platform.email_outbox WHERE id = $1::uuid`,
      [LEGACY_ABORTED_S901_OUTBOX_ID],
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

    await assert.rejects(
      () => db.query(`UPDATE platform.email_outbox SET status = 'unknown', attempt_count = 1 WHERE id = $1::uuid`, [LEGACY_ABORTED_S901_OUTBOX_ID]),
    );
    const failClosed = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      actor: "pat.z@orosvc.com",
      authorized: true,
      ...admissionFields("legacy-void-1"),
    });
    assert.equal(failClosed.ok, true);
    assert.equal(failClosed.idempotent, true);

    const seedFields = admissionFields("recovery-run-1");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "recovery-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("recovery-run-1")),
      ...seedFields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
    process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_ID = "dpl_test_oldready";
    process.env.STAGE2CD_DEPLOYMENT_STATE = "READY";
    process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_STATE = "READY";
    process.env.STAGE2CD_DEPLOYMENT_SHA = ADMISSION_CODE_SHA;
    process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_SHA = ADMISSION_CODE_SHA;
    process.env.STAGE2CD_DEPLOYMENT_ANCHOR = ADMISSION_ANCHOR;
    process.env.STAGE2CD_CODE_SHA = ADMISSION_CODE_SHA;
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "recovery-run-1",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(ADMISSION_CODE_SHA),
      windowStart: seedFields.windowStart,
      windowEnd: seedFields.windowEnd,
      codeSha: seedFields.codeSha,
      deploymentAnchor: seedFields.deploymentAnchor,
      approvalSha256: admissionFields("recovery-bind-1").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
    const sendBytes = d3Manifest({
      sessionId: seeded.sessionId,
      windowStart: seedFields.windowStart,
      windowEnd: seedFields.windowEnd,
      codeSha: ADMISSION_CODE_SHA,
      deploymentAnchor: ADMISSION_ANCHOR,
    });
    const authorized = await authorizeControlledSend({
      query: db.query,
      sessionId: seeded.sessionId,
      actor: "pat.z@orosvc.com",
      approvalBytes: sendBytes,
      approvalSha256: createHash("sha256").update(sendBytes).digest("hex"),
      env: { ...process.env, ...ENABLED },
    });
    assert.equal(authorized.ok, true, authorized.ok ? "" : authorized.reason);
    const sessionFixture = (await buildStage2cdSessionFixtures("recovery-run-1")).find((item) => item.business === "emoro")!;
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
      gmail: reconcileClient({ ...sessionQueued.row!, invoiceNumber: sessionFixture.invoiceNumber }),
      actorEmail: "pat.z@orosvc.com",
      business: "emoro",
      env: ENABLED,
    });
    assert.equal(recovered.ok, true, recovered.reason);
    assert.equal(recovered.deliveryState, "sent_confirmed");
    const emoroClosed = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: false,
      revoked: true,
      updatedBy: "pat.z@orosvc.com",
    });
    assert.equal(emoroClosed.ok, true, emoroClosed.ok ? "" : emoroClosed.reason);
    const emporoFixture = (await buildStage2cdSessionFixtures("recovery-run-1")).find((item) => item.business === "emporo")!;
    const emporoOpened = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emporo",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(emporoOpened.ok, true, emporoOpened.ok ? "" : emporoOpened.reason);
    const emporoApprove = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED,
      body: { mode: "approve", jobId: emporoFixture.jobId, invoiceNumber: emporoFixture.invoiceNumber, sessionId: seeded.sessionId },
    });
    assert.equal(emporoApprove.status, 200, JSON.stringify(await emporoApprove.clone().json()));
    const emporoApproval = await emporoApprove.json() as { approvalId: string };
    const emporoQueued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: emporoApproval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      jobId: emporoFixture.jobId,
      env: ENABLED,
    });
    assert.equal(emporoQueued.ok, true, emporoQueued.reason);
    const emporoSent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: emporoQueued.row!.id,
      approvalId: emporoApproval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      orgId: "oro",
      business: "emporo",
      jobId: emporoFixture.jobId,
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: mockTransport(),
    });
    assert.equal(emporoSent.reason, "accepted_but_unverified", emporoSent.reason);
    const emporoRecovered = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: emporoQueued.row!.id,
      gmail: reconcileClient({ ...emporoQueued.row!, invoiceNumber: emporoFixture.invoiceNumber, business: "emporo" }),
      actorEmail: "pat.z@orosvc.com",
      business: "emporo",
      env: ENABLED,
    });
    assert.equal(emporoRecovered.ok, true, emporoRecovered.reason);
    const legacyBefore = await db.query<{ updated_at: string }>(
      `SELECT updated_at::text AS updated_at FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`,
    );
    const closed = await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "session-lockback" });
    assert.equal(closed.ok, true);
    const legacyAfter = await db.query<{ updated_at: string }>(
      `SELECT updated_at::text AS updated_at FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`,
    );
    assert.equal(legacyAfter[0]?.updated_at, legacyBefore[0]?.updated_at);
    const sessionRow = await db.query<{ status: string }>(
      `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(sessionRow[0]?.status === "closed" || sessionRow[0]?.status === "revoked", true);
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

test("direct send without D3 leaves a real queued approval unsent", async () => {
  const db = await openPg(true);
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedPinnedAbort(db);
    const voided = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      actor: "pat.z@orosvc.com",
      authorized: true,
      ...admissionFields("d3-neg-void"),
    });
    assert.equal(voided.ok, true, voided.reason);
    const seedFields = admissionFields("d3-neg-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "d3-neg-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("d3-neg-run")),
      ...seedFields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
    process.env.STAGE2CD_DEPLOYMENT_ANCHOR = ADMISSION_ANCHOR;
    process.env.STAGE2CD_CODE_SHA = ADMISSION_CODE_SHA;
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "d3-neg-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(ADMISSION_CODE_SHA),
      windowStart: seedFields.windowStart,
      windowEnd: seedFields.windowEnd,
      codeSha: seedFields.codeSha,
      deploymentAnchor: seedFields.deploymentAnchor,
      approvalSha256: admissionFields("d3-neg-bind").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
    const fixture = (await buildStage2cdSessionFixtures("d3-neg-run")).find((item) => item.business === "emoro")!;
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
    const approved = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: ENABLED,
      body: { mode: "approve", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, sessionId: seeded.sessionId },
    });
    assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
    const approval = await approved.json() as { approvalId: string };
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      jobId: fixture.jobId,
      env: ENABLED,
    });
    assert.equal(queued.ok, true, queued.reason);
    let providerCalls = 0;
    const denied = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: queued.row!.id,
      approvalId: approval.approvalId,
      actorEmail: "pat.z@orosvc.com",
      orgId: "oro",
      business: "emoro",
      jobId: fixture.jobId,
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: {
        async send(_message, ctx) {
          const gate = await ctx.beforePost();
          if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
          providerCalls += 1;
          return { ok: true as const, providerMessageId: "should-not-send", threadId: "t", httpStatus: 200 };
        },
      },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "send_authorization_required");
    assert.equal(providerCalls, 0);
    const row = await db.query<{ status: string; provider_message_id: string | null }>(
      `SELECT status, provider_message_id FROM platform.email_outbox WHERE id = $1::uuid`,
      [queued.row!.id],
    );
    assert.notEqual(row[0]?.status, "sent");
    assert.equal((row[0]?.provider_message_id ?? "").trim(), "");
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("authorized queued send rejects a wrong deployment pin and an empty runtime SHA", async () => {
  const db = await openPg(true);
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedPinnedAbort(db);
    const voided = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      actor: "pat.z@orosvc.com",
      authorized: true,
      ...admissionFields("d3-pin-void"),
    });
    assert.equal(voided.ok, true, voided.reason);
    const seedFields = admissionFields("d3-pin-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "d3-pin-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("d3-pin-run")),
      ...seedFields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
    process.env.STAGE2CD_DEPLOYMENT_ANCHOR = ADMISSION_ANCHOR;
    process.env.STAGE2CD_CODE_SHA = ADMISSION_CODE_SHA;
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "d3-pin-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(ADMISSION_CODE_SHA),
      windowStart: seedFields.windowStart,
      windowEnd: seedFields.windowEnd,
      codeSha: seedFields.codeSha,
      deploymentAnchor: seedFields.deploymentAnchor,
      approvalSha256: admissionFields("d3-pin-bind").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
    const sendBytes = d3Manifest({
      sessionId: seeded.sessionId,
      windowStart: seedFields.windowStart,
      windowEnd: seedFields.windowEnd,
      codeSha: ADMISSION_CODE_SHA,
      deploymentAnchor: ADMISSION_ANCHOR,
    });
    const authorized = await authorizeControlledSend({
      query: db.query,
      sessionId: seeded.sessionId,
      actor: "pat.z@orosvc.com",
      approvalBytes: sendBytes,
      approvalSha256: createHash("sha256").update(sendBytes).digest("hex"),
      env: { ...process.env, ...ENABLED },
    });
    assert.equal(authorized.ok, true, authorized.ok ? "" : authorized.reason);

    async function queueBrand(business: "emoro" | "emporo") {
      const fixture = (await buildStage2cdSessionFixtures("d3-pin-run")).find((item) => item.business === business)!;
      const opened = await writeSessionSendGate({
        query: db.query,
        sessionId: seeded.sessionId,
        business,
        sendEnabled: true,
        revoked: false,
        updatedBy: "pat.z@orosvc.com",
        sessionDeadline: new Date(Date.now() + 14 * 60_000),
      });
      assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
      const approved = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        query: db.query,
        env: ENABLED,
        body: { mode: "approve", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, sessionId: seeded.sessionId },
      });
      assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
      const approval = await approved.json() as { approvalId: string };
      const queued = await enqueueProductionGmailSend({
        query: db.query,
        approvalId: approval.approvalId,
        actorEmail: "pat.z@orosvc.com",
        jobId: fixture.jobId,
        env: ENABLED,
      });
      assert.equal(queued.ok, true, queued.reason);
      return { fixture, approvalId: approval.approvalId, outboxId: queued.row!.id };
    }

    async function rejectSend(row: { fixture: { jobId: string }; approvalId: string; outboxId: string }, env: Record<string, string | undefined>, reason: string) {
      let providerCalls = 0;
      const denied = await dispatchProductionGmailSend({
        query: db.query,
        outboxId: row.outboxId,
        approvalId: row.approvalId,
        actorEmail: "pat.z@orosvc.com",
        orgId: "oro",
        business: row.fixture.jobId.includes("emporo") ? "emporo" : "emoro",
        jobId: row.fixture.jobId,
        env,
        now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
        transport: {
          async send(_message, ctx) {
            const gate = await ctx.beforePost();
            if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
            providerCalls += 1;
            return { ok: true as const, providerMessageId: "should-not-send", threadId: "t", httpStatus: 200 };
          },
        },
      });
      assert.equal(denied.reason, reason);
      assert.equal(providerCalls, 0);
    }

    const emoro = await queueBrand("emoro");
    await rejectSend(emoro, { ...ENABLED, STAGE2CD_DEPLOYMENT_ID: "dpl_test_oldready" }, "deployment_id_mismatch");
    await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: false,
      revoked: true,
      updatedBy: "pat.z@orosvc.com",
    });
    const emporo = await queueBrand("emporo");
    await rejectSend(emporo, { ...ENABLED, STAGE2CD_CODE_SHA: "" }, "approval_code_sha_required");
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

test("void fails closed unless both legacy gates are already revoked", async () => {
  const db = await openPg(true);
  try {
    await seedPinnedAbort(db);
    await db.query(`UPDATE platform.invoice_gmail_send_gate SET send_enabled = true, revoked = false WHERE business = 'emoro'`);
    const emoro = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S901")!;
    const denied = await voidNeverAcceptedQueuedOutbox({
      query: db.query, outboxId: LEGACY_ABORTED_S901_OUTBOX_ID, actor: "pat.z@orosvc.com", authorized: true,
      invoiceNumber: emoro.invoiceNumber, jobId: emoro.jobId, business: "emoro",
      ...admissionFields("legacy-void-gate"),
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "legacy_gate_not_revoked");
  } finally {
    await db.close();
  }
});

test("void rejects any outbox other than the pinned aborted S901 row", async () => {
  const db = await openPg(true);
  try {
    await seedPinnedAbort(db);
    const denied = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      actor: "pat.z@orosvc.com",
      authorized: true,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "void_outbox_not_pinned");
    const stillQueued = await db.query<{ status: string }>(
      `SELECT status FROM platform.email_outbox WHERE id = $1::uuid`,
      [LEGACY_ABORTED_S901_OUTBOX_ID],
    );
    assert.equal(stillQueued[0]?.status, "queued");
  } finally {
    await db.close();
  }
});

test("HTTP void stays default-OFF behind its dedicated flag", async () => {
  const db = await openPg(true);
  try {
    await seedLegacy(db);
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
    const denied = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: ENABLED,
      body: { mode: "void_legacy_queued", jobId: "stage2c-synthetic-emoro", invoiceNumber: "TEST_INV_S901", outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", authorized: true },
    });
    assert.equal(denied.status, 403);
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

test("partial 069 schema fails watchdog and backup close-only closed", async () => {
  const db = await openPg(false);
  try {
    await db.query(`CREATE TABLE platform.invoice_gmail_controlled_session (session_id uuid PRIMARY KEY)`);
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
       VALUES ('oro', 'emoro', true, false, clock_timestamp(), 'test'),
              ('oro', 'emporo', true, false, clock_timestamp(), 'test')`,
    );
    const watchdog = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(watchdog.ok, false);
    if (!watchdog.ok) assert.equal(watchdog.reason, "schema_069_partial");
    const closed = await runBackupCloseOnlyLockback({ query: db.query, enabled: true });
    assert.equal(closed.ok, false);
    const gates = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id = 'oro' ORDER BY business`,
    );
    assert.equal(gates.length, 2);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);
  } finally {
    await db.close();
  }
});

test("ledger and 069 schema must agree", async () => {
  const db = await openPg(false);
  try {
    await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
    for (const migrationId of PRODUCTION_SCHEMA_MIGRATION_WHITELIST.slice(0, 7)) {
      await db.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes) VALUES ($1, $2, 'isolated-test', 'pre')`,
        [migrationId, computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url)))],
      );
    }
    const mismatch = await assertMigrationChecksumIntegrity({ query: db.query, mode: "production" });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.reason, "schema_069_ledger_mismatch");
  } finally {
    await db.close();
  }
});
