import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POST as invoiceGmailPost } from "@/app/internal/api/platform/invoice-gmail/route";
import { POST as watchdogPost } from "@/app/internal/api/platform/invoice-gmail/watchdog/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { buildStage2cFixtures, buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { voidNeverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { planSha256ForSessionFixtures, runControlledSessionSeed } from "@/lib/platform/gmail-production/session-recovery";
import { closeBothBrandsOnFatalSend } from "@/lib/platform/gmail-production/watchdog";
import { setGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import {
  runDeterministicStage2cdSession,
  STAGE2CD_OWNER_SESSION_COOKIE_ENV,
} from "@/lib/platform/gmail-production/deterministic-runner";
import { bindSessionDeployment } from "@/lib/platform/gmail-production/admission";
import { d3Manifest, readyControlPlane } from "./stage2cd-evidence";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { runScopedSessionFixtureIdentity, LEGACY_ABORTED_S901_APPROVAL_ID, LEGACY_ABORTED_S901_OUTBOX_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import type { ProductionSendTransport } from "@/lib/platform/gmail-production/production-send";

const RUN_ID = "recovery-run-alt9";

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openPg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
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
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedReadySession(db: Awaited<ReturnType<typeof openPg>>, runId = RUN_ID) {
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
    [LEGACY_ABORTED_S901_APPROVAL_ID, familyKey, invoiceId, emoro.taxSha256, emoro.companionSha256, productionSendAs("emoro").header, bodySha256("Synthetic supervised production probe for TEST_INV_S901."), emoro.notionId],
  );
  await db.query(
    `INSERT INTO platform.email_outbox (
       id, org_id, business, job_id, invoice_id, channel, idempotency_key, status, scheduled_send_at,
       attempt_count, payload, transport
     ) VALUES ($1::uuid, 'oro', 'emoro', $2, $3, 'tax_invoice', $4, 'queued', clock_timestamp() - interval '20 minutes',
       0, $5::jsonb, 'gmail_api_https')`,
    [LEGACY_ABORTED_S901_OUTBOX_ID, emoro.jobId, invoiceId, `oro:emoro:gmail-prod:${invoiceId}:TEST_INV_S901::${LEGACY_ABORTED_S901_APPROVAL_ID}`, JSON.stringify({ productionGmail: true, approvalId: LEGACY_ABORTED_S901_APPROVAL_ID, invoiceNumber: "TEST_INV_S901", rootInvoiceId: invoiceId })],
  );
  await db.query(
    `INSERT INTO platform.invoice_send_family_barrier (
       org_id, business, family_key, base_family_key, invoice_id, invoice_number, root_invoice_id, revision_key,
       state, path, claim_token, claimed_at, outbox_id, last_error
     ) VALUES ('oro', 'emoro', $1, $1, $2, 'TEST_INV_S901', $2, '', 'claimed', 'gmail_api_https', $3, clock_timestamp(), $4::uuid, '')`,
    [familyKey, invoiceId, "claim-s901-abort", LEGACY_ABORTED_S901_OUTBOX_ID],
  );
  await db.query(
    `INSERT INTO platform.invoice_gmail_send_attempt_ledger (org_id, business, family_key, outbox_id, claim_token, attempt_no, path)
     VALUES ('oro', 'emoro', $1, $2::uuid, $3, 1, 'gmail_api_https')`,
    [familyKey, LEGACY_ABORTED_S901_OUTBOX_ID, "claim-s901-abort"],
  );
  await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "stage2-backup-close-only" });
  const windowStart = new Date(Date.now() - 60_000).toISOString();
  const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
  const voidBytes = Buffer.from(`void-${runId}`);
  const voided = await voidNeverAcceptedQueuedOutbox({
    query: db.query,
    outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
    actor: "pat.z@orosvc.com",
    authorized: true,
    approvalSha256: createHash("sha256").update(voidBytes).digest("hex"),
    windowStart,
    windowEnd,
    codeSha: "ab".repeat(20),
    deploymentAnchor: "isolated-admission-anchor",
  });
  assert.equal(voided.ok, true, voided.reason);
  const fixtures = await buildStage2cdSessionFixtures(runId);
  const seeded = await runControlledSessionSeed({
    query: db.query,
    authorized: true,
    runId,
    actor: "pat.z@orosvc.com",
    approvalSha256: createHash("sha256").update(runId).digest("hex"),
    approvalBytes: Buffer.from(runId),
    expectedPlanSha256: planSha256ForSessionFixtures(fixtures),
    windowStart,
    windowEnd,
    codeSha: "ab".repeat(20),
    deploymentAnchor: "isolated-admission-anchor",
  });
  assert.equal(seeded.ok, true, seeded.reason);
  process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_ID = "dpl_test_oldready";
  process.env.STAGE2CD_DEPLOYMENT_STATE = "READY";
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_STATE = "READY";
  process.env.STAGE2CD_DEPLOYMENT_SHA = "ab".repeat(20);
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_SHA = "ab".repeat(20);
  process.env.STAGE2CD_DEPLOYMENT_ANCHOR = "isolated-admission-anchor";
  process.env.STAGE2CD_CODE_SHA = "ab".repeat(20);
  const bound = await bindSessionDeployment({
    query: db.query,
    sessionId: seeded.sessionId,
    runId,
    deploymentId: "dpl_test_ready",
    previousDeploymentId: "dpl_test_oldready",
    actor: "pat.z@orosvc.com",
    approvalSha256: createHash("sha256").update(`bind-${runId}`).digest("hex"),
    windowStart,
    windowEnd,
    codeSha: "ab".repeat(20),
    deploymentAnchor: "isolated-admission-anchor",
    controlPlane: readyControlPlane("ab".repeat(20)),
  });
  assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
  const { authorizeControlledSend } = await import("@/lib/platform/gmail-production/admission");
  const sendBytes = d3Manifest({
    sessionId: seeded.sessionId,
    windowStart,
    windowEnd,
    codeSha: "ab".repeat(20),
    deploymentAnchor: "isolated-admission-anchor",
  });
  const sendAuth = await authorizeControlledSend({
    query: db.query,
    sessionId: seeded.sessionId,
    actor: "pat.z@orosvc.com",
    approvalBytes: sendBytes,
    approvalSha256: createHash("sha256").update(sendBytes).digest("hex"),
  });
  assert.equal(sendAuth.ok, true, sendAuth.ok ? "" : sendAuth.reason);
  return { sessionId: seeded.sessionId, fixtures };
}

function fakeTransport(providerId: string): ProductionSendTransport {
  return {
    async send(_message, ctx) {
      const gate = await ctx.beforePost();
      if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
      return { ok: true as const, providerMessageId: providerId, threadId: "t1", httpStatus: 200 };
    },
  };
}

function fakeGmail(providerId: string, sent: { subject: string; ref: string; from: string }): GmailReconcileClient {
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() { return { messages: [{ id: providerId }], nextPageToken: null, resultSizeEstimate: 1 }; },
    async getMessage() {
      return {
        id: providerId,
        threadId: "t1",
        labelIds: ["SENT"],
        internalDate: String(Date.now()),
        payload: {
          headers: [
            { name: EMAIL_OUTBOX_REF_HEADER, value: sent.ref },
            { name: "Message-ID", value: "<prod-session@orosvc.com>" },
            { name: "From", value: sent.from },
            { name: "To", value: "zhuyubskl@gmail.com" },
            { name: "Subject", value: sent.subject },
          ],
        },
      };
    },
  };
}

async function withRouteEnv<T>(db: Awaited<ReturnType<typeof openPg>>, now: { value: number }, gmailState: { subject: string; ref: string; from: string; providerId: string; sends?: number }, fn: () => Promise<T>): Promise<T> {
  const previous = {
    hooks: process.env.STAGE2CD_ROUTE_TEST_HOOKS,
    url: process.env.PLATFORM_DATABASE_URL,
    secret: process.env.INTERNAL_SESSION_SECRET,
    allow: process.env.INTERNAL_ALLOWED_EMAILS,
    googleId: process.env.GOOGLE_CLIENT_ID,
    googleSecret: process.env.GOOGLE_CLIENT_SECRET,
    send: process.env.INVOICE_GMAIL_PRODUCTION_SEND_ENABLED,
    approval: process.env.INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED,
    probe: process.env.INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED,
    reconcile: process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED,
    reconcileMode: process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE,
    scope: process.env.INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE,
    mailbox: process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX,
    watchdog: process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED,
    deploymentId: process.env.STAGE2CD_DEPLOYMENT_ID,
  };
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  process.env.INVOICE_GMAIL_PRODUCTION_SEND_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE = "gmail_metadata_bounded";
  process.env.INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
  process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX = "pat.z@orosvc.com";
  process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = "true";
  process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
  process.env.STAGE2CD_DEPLOYMENT_ANCHOR = "isolated-admission-anchor";
  process.env.STAGE2CD_CODE_SHA = "ab".repeat(20);
  setGmailRouteTestHooks({
    query: db.query,
    now: new Date(now.value),
    transport: {
      async send(message, ctx) {
        gmailState.subject = message.subject;
        gmailState.ref = message.reconciliationRef;
        gmailState.from = message.from;
        gmailState.sends = (gmailState.sends ?? 0) + 1;
        gmailState.providerId = `gmail-e2e-${gmailState.sends}`;
        return fakeTransport(gmailState.providerId).send(message, ctx);
      },
    },
    gmail: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() {
        const baseline = Array.from({ length: 800 }, (_, index) => ({ id: `baseline-${index}` }));
        const sent = (gmailState.sends ?? 0) > 0 ? [{ id: gmailState.providerId }] : [];
        return { messages: [...baseline, ...sent], nextPageToken: null, resultSizeEstimate: baseline.length + sent.length };
      },
      async getMessage(request) {
        if (request.id.startsWith("baseline-")) {
          return {
            id: request.id,
            labelIds: ["SENT"],
            internalDate: String(now.value - 60 * 60 * 1000),
            payload: { headers: [{ name: "Message-ID", value: `<${request.id}@mail.gmail.com>` }] },
          };
        }
        const rows = await db.query<{ reconciliation_ref: string; business: "emoro" | "emporo"; subject: string }>(
          `SELECT reconciliation_ref, business, payload->>'subject' AS subject
             FROM platform.email_outbox
            WHERE payload->>'productionGmail' = 'true'
              AND status IN ('unknown', 'sending', 'sent')
            ORDER BY updated_at DESC
            LIMIT 1`,
        );
        const row = rows[0];
        return {
          id: request.id,
          threadId: "t1",
          labelIds: ["SENT"],
          internalDate: String(now.value),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: row?.reconciliation_ref ?? gmailState.ref },
              { name: "Message-ID", value: "<prod-session@orosvc.com>" },
              { name: "From", value: productionSendAs(row?.business ?? "emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: row?.subject ?? gmailState.subject },
            ],
          },
        };
      },
    },
  });
  try {
    return await fn();
  } finally {
    setGmailRouteTestHooks(null);
    for (const [key, value] of Object.entries({
      STAGE2CD_ROUTE_TEST_HOOKS: previous.hooks,
      PLATFORM_DATABASE_URL: previous.url,
      INTERNAL_SESSION_SECRET: previous.secret,
      INTERNAL_ALLOWED_EMAILS: previous.allow,
      GOOGLE_CLIENT_ID: previous.googleId,
      GOOGLE_CLIENT_SECRET: previous.googleSecret,
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: previous.send,
      INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: previous.approval,
      INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: previous.probe,
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: previous.reconcile,
      INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: previous.reconcileMode,
      INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: previous.scope,
      INVOICE_GMAIL_PRODUCTION_MAILBOX: previous.mailbox,
      INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: previous.watchdog,
      STAGE2CD_DEPLOYMENT_ID: previous.deploymentId,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function routeFetch(cookie: string, now: { value: number }, input: { path: string; body?: Record<string, unknown> }) {
  setGmailRouteTestHooks({
    ...(await import("@/lib/platform/gmail-production/route-test-hooks")).readGmailRouteTestHooks(),
    now: new Date(now.value),
  });
  const request = new Request(`http://127.0.0.1${input.path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE}=${cookie}`,
    },
    body: input.body ? JSON.stringify(input.body) : undefined,
  });
  const response = input.path.includes("/watchdog") ? await watchdogPost(request) : await invoiceGmailPost(request);
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { status: response.status, body };
}

test("deterministic runner drives both brands through real route handlers on a non-default run", async () => {
  const db = await openPg();
  try {
    const { sessionId, fixtures } = await seedReadySession(db);
    const now = { value: Date.now() };
    const gmailState = { subject: "", ref: "", from: "", providerId: "gmail-session-1" };
    await withRouteEnv(db, now, gmailState, async () => {
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const receipt = await runDeterministicStage2cdSession({
        env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
        argv: ["node", "runner", "--run"],
        brands: fixtures.map((fixture) => ({
          business: fixture.business,
          jobId: fixture.jobId,
          invoiceNumber: fixture.invoiceNumber,
          orgId: "oro",
          sessionId,
        })),
        deps: {
          now: () => now.value,
          sleep: async (ms) => { now.value += ms; },
          log: () => undefined,
          fetchJson: (input) => routeFetch(cookie, now, input),
        },
      });
      assert.equal(receipt.ok, true, receipt.reason);
      assert.equal(receipt.sessionClosed, true);
      assert.equal(receipt.brands.length, 2);
      const session = await db.query<{ status: string }>(
        `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
        [sessionId],
      );
      assert.equal(session[0]?.status, "closed");
      const alt = runScopedSessionFixtureIdentity(RUN_ID, "emoro");
      assert.notEqual(alt.invoiceNumber, runScopedSessionFixtureIdentity("recovery-run-1", "emoro").invoiceNumber);
    });
  } finally {
    await db.close();
  }
});

async function runFailureScenario(input: {
  runId: string;
  throwOnApprove?: boolean;
  mismatchProvider?: boolean;
  failCloseOnly?: boolean;
}) {
  const db = await openPg();
  try {
    const { sessionId, fixtures } = await seedReadySession(db, input.runId);
    const emoro = fixtures.find((item) => item.business === "emoro")!;
    const now = { value: Date.now() };
    const gmailState = { subject: "", ref: "", from: "", providerId: "gmail-session-1", sends: 0 };
    return await withRouteEnv(db, now, gmailState, async () => {
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const steps: string[] = [];
      let closeOnlyCalls = 0;
      const receipt = await runDeterministicStage2cdSession({
        env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
        argv: ["node", "runner"],
        brands: [{ business: "emoro", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber, orgId: "oro", sessionId }],
        deps: {
          now: () => now.value,
          sleep: async (ms) => { now.value += ms; },
          log: () => undefined,
          fetchJson: async (req) => {
            if (req.path.includes("backupCloseOnly=true")) {
              closeOnlyCalls += 1;
              steps.push("close-only");
              if (input.failCloseOnly) return { status: 200, body: { ok: true, locked: 2, fatalLockbackFailed: false } };
              return routeFetch(cookie, now, req);
            }
            if (req.path.includes("/watchdog")) steps.push("watchdog");
            if (req.body?.mode) steps.push(String(req.body.mode));
            if (input.throwOnApprove && req.body?.mode === "approve") throw new Error("network_error");
            const response = await routeFetch(cookie, now, req);
            if (input.mismatchProvider && req.body?.mode === "reconcile" && response.status === 200) {
              return { status: 200, body: { ...response.body, providerMessageId: "gmail-other" } };
            }
            return response;
          },
        },
      });
      return { receipt, steps, closeOnlyCalls, sends: gmailState.sends ?? 0 };
    });
  } finally {
    await db.close();
  }
}

test("runner network error reaches approve on a fresh session and verifies close-only", async () => {
  const result = await runFailureScenario({ runId: "recovery-run-net-1", throwOnApprove: true });
  assert.equal(result.steps.includes("gate"), true);
  assert.equal(result.steps.includes("approve"), true);
  assert.equal(result.steps.includes("send"), false);
  assert.equal(result.receipt.reason, "network_error");
  assert.equal(result.receipt.backupCloseOnly, true);
  assert.equal(result.receipt.backupCloseOnlyVerified, true);
  assert.equal(result.closeOnlyCalls, 1);
  assert.equal(result.sends, 0);
});

test("runner provider mismatch reaches reconcile on a fresh session and verifies close-only", async () => {
  const result = await runFailureScenario({ runId: "recovery-run-mismatch-1", mismatchProvider: true });
  assert.equal(result.steps.includes("send"), true);
  assert.equal(result.steps.includes("reconcile"), true);
  assert.equal(result.receipt.reason, "provider_message_id_mismatch");
  assert.equal(result.receipt.backupCloseOnly, true);
  assert.equal(result.receipt.backupCloseOnlyVerified, true);
  assert.equal(result.closeOnlyCalls, 1);
  assert.equal(result.sends, 1);
});

test("runner close-only failure is reported when verification is incomplete", async () => {
  const result = await runFailureScenario({ runId: "recovery-run-close-1", throwOnApprove: true, failCloseOnly: true });
  assert.equal(result.steps.includes("approve"), true);
  assert.equal(result.receipt.reason, "backup_close_only_failed");
  assert.equal(result.receipt.backupCloseOnly, true);
  assert.equal(result.receipt.backupCloseOnlyVerified, false);
  assert.equal(result.closeOnlyCalls, 1);
  assert.equal(result.sends, 0);
});

test("runner accepts a direct HTTP 200 sent_confirmed dispatch response", async () => {
  const db = await openPg();
  try {
    const { sessionId, fixtures } = await seedReadySession(db, "recovery-run-200-1");
    const emoro = fixtures.find((item) => item.business === "emoro")!;
    const now = { value: Date.now() };
    const gmailState = { subject: "", ref: "", from: "", providerId: "gmail-session-1", sends: 0 };
    await withRouteEnv(db, now, gmailState, async () => {
      setGmailRouteTestHooks({
        ...((await import("@/lib/platform/gmail-production/route-test-hooks")).readGmailRouteTestHooks() ?? {}),
        confirmSend: true,
      });
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const steps: string[] = [];
      const receipt = await runDeterministicStage2cdSession({
        env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
        argv: ["node", "runner"],
        brands: [{ business: "emoro", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber, orgId: "oro", sessionId }],
        deps: {
          now: () => now.value,
          sleep: async (ms) => { now.value += ms; },
          log: () => undefined,
          fetchJson: async (req) => {
            if (req.body?.mode) steps.push(String(req.body.mode));
            if (req.path.includes("/watchdog") && !req.path.includes("backupCloseOnly")) steps.push("watchdog");
            const response = await routeFetch(cookie, now, req);
            if (req.body?.mode === "send") {
              assert.equal(response.status, 200);
              assert.equal(response.body.deliveryState, "sent_confirmed");
              assert.equal(response.body.status, "sent");
              assert.equal(typeof response.body.providerMessageId, "string");
              assert.notEqual(response.body.providerMessageId, "");
            }
            return response;
          },
        },
      });
      assert.equal(receipt.ok, true, receipt.reason);
      assert.equal(steps.includes("send"), true);
      assert.equal(steps.includes("reconcile"), false);
      assert.equal(steps.filter((step) => step === "watchdog").length >= 2, true);
      assert.equal(gmailState.sends, 1);
    });
  } finally {
    await db.close();
  }
});
