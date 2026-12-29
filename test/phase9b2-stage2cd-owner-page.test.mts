import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET as stageGet, POST as stagePost } from "@/app/internal/api/platform/stage2cd/route";
import { POST as invoiceGmailPost } from "@/app/internal/api/platform/invoice-gmail/route";
import { POST as watchdogPost } from "@/app/internal/api/platform/invoice-gmail/watchdog/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { buildStage2cFixtures, buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { planSha256ForSessionFixtures } from "@/lib/platform/gmail-production/session-recovery";
import { closeBothBrandsOnFatalSend } from "@/lib/platform/gmail-production/watchdog";
import { setGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import { runDeterministicStage2cdSession } from "@/lib/platform/gmail-production/deterministic-runner";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { runScopedSessionFixtureIdentity, LEGACY_ABORTED_S901_APPROVAL_ID, LEGACY_ABORTED_S901_OUTBOX_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { assertServingDeploymentEvidence } from "@/lib/platform/gmail-production/deployment-evidence";

const CODE_SHA = "ab".repeat(20);
const ANCHOR = "isolated-admission-anchor";
const RUN_ID = "owner-page-run";
const TARGET = {
  project: "local",
  branch: "local",
  endpoint: "local",
  database: "postgres",
  role: "postgres",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

function sha(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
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
  const emoro = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === "TEST_INV_S901")!;
  const docs = await db.query<{ id: string }>(`SELECT id::text AS id FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`);
  const invoiceId = docs[0]!.id;
  const familyKey = invoiceFamilyKey({ orgId: "oro", business: "emoro", invoiceId, invoiceNumber: "TEST_INV_S901", rootInvoiceId: invoiceId });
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
}

function request(path: string, cookie: string, body?: Record<string, unknown>, origin = "http://localhost"): Request {
  return new Request(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      cookie: `${SESSION_COOKIE}=${cookie}`,
      origin,
      host: "www.orosvc.com",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("serving deployment evidence replaces the Vercel REST token", () => {
  const ok = assertServingDeploymentEvidence({
    env: {
      VERCEL_ENV: "production",
      VERCEL_DEPLOYMENT_ID: "dpl_test_ready",
      VERCEL_GIT_COMMIT_SHA: CODE_SHA,
      VERCEL_PROJECT_ID: "prj_2j3xNSrNK9Mn8zMAeLfrBV7otVHy",
    },
    host: "www.orosvc.com",
    deploymentId: "dpl_test_ready",
    previousDeploymentId: "dpl_test_oldready",
    codeSha: CODE_SHA,
  });
  assert.equal(ok.ok, true);
  const preview = assertServingDeploymentEvidence({
    env: { VERCEL_ENV: "preview", VERCEL_DEPLOYMENT_ID: "dpl_test_ready", VERCEL_GIT_COMMIT_SHA: CODE_SHA },
    host: "www.orosvc.com",
    deploymentId: "dpl_test_ready",
    previousDeploymentId: "dpl_test_oldready",
    codeSha: CODE_SHA,
  });
  assert.equal(preview.ok, false);
});

test("owner page flow rejects non-owner, cross-origin, and flag-off writes", async () => {
  const db = await openPg();
  const previous = {
    hooks: process.env.STAGE2CD_ROUTE_TEST_HOOKS,
    url: process.env.PLATFORM_DATABASE_URL,
    secret: process.env.INTERNAL_SESSION_SECRET,
    allow: process.env.INTERNAL_ALLOWED_EMAILS,
  };
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  setGmailRouteTestHooks({ query: db.query });
  try {
    const owner = await signSession("pat.z@orosvc.com", "Pat");
    const staff = await signSession("staff@orosvc.com", "Staff");
    const preflight = await stageGet(request("/internal/api/platform/stage2cd", owner));
    assert.equal(preflight.status, 200);
    const preflightBody = await preflight.json() as { ok?: boolean; wrote?: boolean; flags?: { productionAdmission?: boolean } };
    assert.equal(preflightBody.ok, true);
    assert.equal(preflightBody.wrote, false);
    assert.equal(preflightBody.flags?.productionAdmission, false);
    const staffDenied = await stagePost(request("/internal/api/platform/stage2cd", staff, { mode: "seed_session" }));
    assert.equal(staffDenied.status, 403);
    const cross = await stagePost(request("/internal/api/platform/stage2cd", owner, { mode: "seed_session" }, "https://evil.example"));
    assert.equal(cross.status, 403);
    const flagOff = await stagePost(request("/internal/api/platform/stage2cd", owner, {
      mode: "seed_session",
      approvalManifest: "{}",
      approvalSha256: sha("{}"),
    }));
    assert.equal(flagOff.status, 403);
  } finally {
    setGmailRouteTestHooks(null);
    process.env.STAGE2CD_ROUTE_TEST_HOOKS = previous.hooks;
    process.env.PLATFORM_DATABASE_URL = previous.url;
    process.env.INTERNAL_SESSION_SECRET = previous.secret;
    process.env.INTERNAL_ALLOWED_EMAILS = previous.allow;
    await db.close();
  }
});

test("owner page runs B through D on real endpoints and rejects a second start", async () => {
  const db = await openPg();
  await seedLegacy(db);
  const windowStart = new Date(Date.now() - 60_000).toISOString();
  const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
  const previous = { ...process.env };
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED = "true";
  process.env.STAGE2CD_PRODUCTION_ADMISSION_ENABLED = "true";
  process.env.STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_SEND_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED = "true";
  process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE = "gmail_metadata_bounded";
  process.env.INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
  process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX = "pat.z@orosvc.com";
  process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = "true";
  process.env.STAGE2CD_DEPLOYMENT_ANCHOR = ANCHOR;
  process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
  process.env.STAGE2CD_CODE_SHA = CODE_SHA;
  const gmailState = { subject: "", ref: "", from: "", providerId: "gmail-owner-1", sent: false };
  const baselineIds = Array.from({ length: 800 }, (_, index) => `baseline-${index}`);
  const now = { value: Date.now() };
  setGmailRouteTestHooks({
    query: db.query,
    now: new Date(now.value),
    confirmSend: true,
    transport: {
      async send(message, ctx) {
        gmailState.subject = message.subject;
        gmailState.ref = message.reconciliationRef;
        gmailState.from = message.from;
        const gate = await ctx.beforePost();
        if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
        gmailState.sent = true;
        gmailState.providerId = `gmail-owner-${gmailState.ref || "send"}`;
        return { ok: true as const, providerMessageId: gmailState.providerId, threadId: "t1", httpStatus: 200 };
      },
    },
    gmail: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() {
        const ids = gmailState.sent ? [...baselineIds, gmailState.providerId] : baselineIds;
        return { messages: ids.map((id) => ({ id })), nextPageToken: null, resultSizeEstimate: ids.length };
      },
      async getMessage(request) {
        if (baselineIds.includes(request.id)) {
          return {
            id: request.id,
            labelIds: ["SENT"],
            internalDate: String(now.value - 60 * 60 * 1000),
            payload: { headers: [{ name: "From", value: "Old <old@orosvc.com>" }, { name: "To", value: "old@example.com" }, { name: "Subject", value: "old" }, { name: "Message-ID", value: `<${request.id}@mail.gmail.com>` }] },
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
    const cookie = await signSession("pat.z@orosvc.com", "Pat");
    const { readLiveDatabaseIdentity } = await import("@/lib/platform/gmail-production/production-safe-entry");
    const live = await readLiveDatabaseIdentity(db.query);
    TARGET.database = live.database;
    TARGET.role = live.role;
    TARGET.endpoint = live.endpoint;
    TARGET.project = live.project || "local";
    TARGET.branch = live.branch || "local";
    const voidManifest = JSON.stringify({
      kind: "stage2cd-legacy-queued-void-approval",
      window_start: windowStart,
      window_end: windowEnd,
      org_id: "oro",
      code_sha: CODE_SHA,
      plan_sha256: sha(`${LEGACY_ABORTED_S901_OUTBOX_ID}|TEST_INV_S901|stage2c-synthetic-emoro|emoro|oro`),
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      outbox_id: LEGACY_ABORTED_S901_OUTBOX_ID,
      invoice_number: "TEST_INV_S901",
      job_id: "stage2c-synthetic-emoro",
      business: "emoro",
      target: TARGET,
    });
    process.env.STAGE2CD_APPROVED_SHA256S = sha(voidManifest);
    const voided = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", cookie, {
      mode: "void_legacy_queued",
      authorized: true,
      approvalManifest: voidManifest,
      approvalSha256: sha(voidManifest),
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      invoiceNumber: "TEST_INV_S901",
      jobId: "stage2c-synthetic-emoro",
    }));
    assert.equal(voided.status, 200, JSON.stringify(await voided.clone().json()));

    const fixtures = await buildStage2cdSessionFixtures(RUN_ID);
    const seedManifest = JSON.stringify({
      kind: "stage2cd-controlled-session-approval",
      window_start: windowStart,
      window_end: windowEnd,
      org_id: "oro",
      code_sha: CODE_SHA,
      plan_sha256: planSha256ForSessionFixtures(fixtures),
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      run_id: RUN_ID,
      target: TARGET,
      fixtures: fixtures.map((fixture) => ({
        invoice_number: fixture.invoiceNumber,
        business: fixture.business,
        job_id: fixture.jobId,
        notion_id: fixture.notionId,
        tax_sha256: fixture.taxSha256,
        companion_sha256: fixture.companionSha256,
      })),
    });
    process.env.STAGE2CD_APPROVED_SHA256S = [sha(voidManifest), sha(seedManifest)].join(",");
    const seeded = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
      mode: "seed_session",
      approvalManifest: seedManifest,
      approvalSha256: sha(seedManifest),
    }));
    const seedBody = await seeded.json() as { ok?: boolean; reason?: string; sessionId?: string; brands?: Array<{ business: "emoro" | "emporo"; jobId: string; invoiceNumber: string; orgId: string; sessionId: string }> };
    assert.equal(seeded.status, 200, JSON.stringify(seedBody));
    const sessionId = seedBody.sessionId ?? "";
    const reloaded = await stageGet(request("/internal/api/platform/stage2cd", cookie));
    const reloadBody = await reloaded.json() as { session?: { sessionId?: string; runId?: string; status?: string; brands?: unknown[] } };
    assert.equal(reloadBody.session?.sessionId, sessionId);
    assert.equal(reloadBody.session?.status, "seeded");
    assert.equal(reloadBody.session?.brands?.length, 2);

    const bindTemplate = JSON.stringify({
      kind: "stage2cd-deployment-bind-approval",
      window_start: windowStart,
      window_end: windowEnd,
      org_id: "oro",
      code_sha: CODE_SHA,
      plan_sha256: "11".repeat(32),
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      run_id: RUN_ID,
      session_id: "<SESSION_ID_FROM_CARD_C>",
      deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
      previous_deployment_id: "dpl_test_oldready",
      target: TARGET,
    });
    process.env.STAGE2CD_APPROVED_SHA256S = [sha(voidManifest), sha(seedManifest), sha(bindTemplate)].join(",");
    const bound = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
      mode: "bind_deployment",
      sessionId,
      approvalManifest: bindTemplate,
      approvalSha256: sha(bindTemplate),
    }));
    assert.equal(bound.status, 200, JSON.stringify(await bound.clone().json()));

    const unpinned = JSON.stringify({
      kind: "stage2cd-controlled-send-approval",
      window_start: windowStart,
      window_end: windowEnd,
      org_id: "oro",
      code_sha: CODE_SHA,
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      session_id: sessionId,
      deployment_id: "dpl_test_ready",
    });
    const emoroPin = runScopedSessionFixtureIdentity(RUN_ID, "emoro");
    const unpinnedResponse = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", cookie, {
      mode: "authorize_controlled_send",
      sessionId,
      jobId: emoroPin.jobId,
      invoiceNumber: emoroPin.invoiceNumber,
      approvalManifest: unpinned,
      approvalSha256: sha(unpinned),
    }));
    assert.equal(unpinnedResponse.status, 409, JSON.stringify(await unpinnedResponse.clone().json()));
    assert.equal((await unpinnedResponse.json() as { reason?: string }).reason, "approval_sha256_not_pinned");
    const receiptsAfterReject = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM platform.invoice_gmail_admission_receipt WHERE kind = 'stage2cd-controlled-send-approval'`,
    );
    assert.equal(receiptsAfterReject[0]?.n, 0);

    const sendTemplate = JSON.stringify({
      kind: "stage2cd-controlled-send-approval",
      window_start: windowStart,
      window_end: windowEnd,
      org_id: "oro",
      code_sha: CODE_SHA,
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      session_id: "<SESSION_ID_FROM_CARD_C>",
      deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
    });
    process.env.STAGE2CD_APPROVED_SHA256S = [sha(voidManifest), sha(seedManifest), sha(bindTemplate), sha(sendTemplate)].join(",");
    const statusBefore = await db.query<{ status: string }>(`SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`, [sessionId]);
    process.env.STAGE2CD_PRODUCTION_ADMISSION_ENABLED = "";
    const flagOff = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
    assert.equal(flagOff.status, 403);
    process.env.STAGE2CD_PRODUCTION_ADMISSION_ENABLED = "true";
    const noD3 = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
    assert.equal(noD3.status, 409);
    assert.equal((await noD3.json() as { reason?: string }).reason, "send_authorization_required");
    await db.query(`UPDATE platform.invoice_gmail_controlled_session SET window_end = clock_timestamp() - interval '1 minute' WHERE session_id = $1::uuid`, [sessionId]);
    const expired = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
    assert.equal(expired.status, 409);
    await db.query(`UPDATE platform.invoice_gmail_controlled_session SET window_end = $2::timestamptz WHERE session_id = $1::uuid`, [sessionId, windowEnd]);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_other";
    const wrongDeployment = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
    assert.equal(wrongDeployment.status, 409);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_ready";
    const statusAfterRejects = await db.query<{ status: string }>(`SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`, [sessionId]);
    assert.equal(statusAfterRejects[0]?.status, statusBefore[0]?.status);
    const receiptsAfterStartRejects = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM platform.invoice_gmail_admission_receipt WHERE kind = 'stage2cd-controlled-send-approval'`,
    );
    assert.equal(receiptsAfterStartRejects[0]?.n, 0);

    const authorized = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", cookie, {
      mode: "authorize_controlled_send",
      sessionId,
      jobId: emoroPin.jobId,
      invoiceNumber: emoroPin.invoiceNumber,
      approvalManifest: sendTemplate,
      approvalSha256: sha(sendTemplate),
    }));
    assert.equal(authorized.status, 200, JSON.stringify(await authorized.clone().json()));

    const restored = await stageGet(request("/internal/api/platform/stage2cd", cookie));
    const restoredBody = await restored.json() as { session?: { sessionId?: string; deploymentId?: string } };
    assert.equal(restoredBody.session?.sessionId, sessionId);
    assert.equal(restoredBody.session?.deploymentId, "dpl_test_ready");
    const [started, concurrent] = await Promise.all([
      stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId: restoredBody.session?.sessionId })),
      stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId })),
    ]);
    const startStatuses = [started.status, concurrent.status].sort();
    assert.deepEqual(startStatuses, [200, 409]);
    const second = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
    assert.equal(second.status, 409);

    const receipt = await runDeterministicStage2cdSession({
      env: { STAGE2CD_BROWSER_SESSION: "1", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
      argv: ["--run"],
      brands: seedBody.brands ?? [],
      deps: {
        now: () => now.value,
        sleep: async (ms) => {
          now.value += ms;
          setGmailRouteTestHooks({ ...((await import("@/lib/platform/gmail-production/route-test-hooks")).readGmailRouteTestHooks() ?? {}), now: new Date(now.value) });
        },
        log: () => undefined,
        fetchJson: async ({ path, body }) => {
          setGmailRouteTestHooks({ ...((await import("@/lib/platform/gmail-production/route-test-hooks")).readGmailRouteTestHooks() ?? {}), now: new Date(now.value) });
          const response = path.includes("/watchdog")
            ? await watchdogPost(request(path, cookie, body ?? {}))
            : path.includes("/stage2cd")
              ? await stagePost(request(path, cookie, body ?? {}))
              : await invoiceGmailPost(request(path, cookie, body ?? {}));
          return { status: response.status, body: await response.json() as Record<string, unknown> };
        },
      },
    });
    assert.equal(receipt.ok, true, receipt.reason);

    const abortSession = sessionId;
    const closed = await watchdogPost(request(`/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${abortSession}`, cookie, {}));
    assert.equal(closed.status, 200);
  } finally {
    setGmailRouteTestHooks(null);
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    await db.close();
  }
});
