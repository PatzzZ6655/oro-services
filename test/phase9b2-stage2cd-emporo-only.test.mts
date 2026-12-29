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
import { runDeterministicStage2cdSession, STAGE2CD_OWNER_SESSION_COOKIE_ENV } from "@/lib/platform/gmail-production/deterministic-runner";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { runScopedSessionFixtureIdentity, LEGACY_ABORTED_S901_APPROVAL_ID, LEGACY_ABORTED_S901_OUTBOX_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";

const CODE_SHA = "ab".repeat(20);
const ANCHOR = "isolated-admission-anchor";
const TARGET = { project: "local", branch: "local", endpoint: "local", database: "postgres", role: "postgres" };

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

function sha(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function stage2cJob(): string {
  return "stage2c-synthetic-emoro";
}

async function liveTarget(db: Awaited<ReturnType<typeof openPg>>) {
  const { readLiveDatabaseIdentity } = await import("@/lib/platform/gmail-production/production-safe-entry");
  const live = await readLiveDatabaseIdentity(db.query);
  return {
    project: live.project || "local",
    branch: live.branch || "local",
    endpoint: live.endpoint,
    database: live.database,
    role: live.role,
  };
}

function request(path: string, cookie: string, body?: Record<string, unknown>): Request {
  return new Request(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      cookie: `${SESSION_COOKIE}=${cookie}`,
      origin: "http://localhost",
      host: "www.orosvc.com",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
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

type Harness = {
  db: Awaited<ReturnType<typeof openPg>>;
  cookie: string;
  runId: string;
  sessionId: string;
  emporo: { jobId: string; invoiceNumber: string };
  sends: number;
  failReconcile: boolean;
};

async function withEnv<T>(db: Awaited<ReturnType<typeof openPg>>, patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = { ...process.env };
  Object.assign(process.env, {
    STAGE2CD_ROUTE_TEST_HOOKS: "1",
    PLATFORM_DATABASE_URL: db.url,
    INTERNAL_SESSION_SECRET: "stage2cd-route-test-secret",
    INTERNAL_ALLOWED_EMAILS: "pat.z@orosvc.com",
    GOOGLE_CLIENT_ID: "stage2cd-route-test-client",
    GOOGLE_CLIENT_SECRET: "stage2cd-route-test-google",
    STAGE2CD_PRODUCTION_ADMISSION_ENABLED: "true",
    STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
    INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
    INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
    INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true",
    STAGE2CD_DEPLOYMENT_ANCHOR: ANCHOR,
    STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
    STAGE2CD_CODE_SHA: CODE_SHA,
    ...patch,
  });
  try {
    return await fn();
  } finally {
    setGmailRouteTestHooks(null);
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
}

async function prepareEmporoOnly(db: Awaited<ReturnType<typeof openPg>>, runId: string, harness: { sends: number; failReconcile: boolean }): Promise<Harness> {
  await seedLegacy(db);
  const cookie = await signSession("pat.z@orosvc.com", "Pat");
  const windowStart = new Date(Date.now() - 60_000).toISOString();
  const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
  const { readLiveDatabaseIdentity } = await import("@/lib/platform/gmail-production/production-safe-entry");
  const live = await readLiveDatabaseIdentity(db.query);
  const target = {
    project: live.project || "local",
    branch: live.branch || "local",
    endpoint: live.endpoint,
    database: live.database,
    role: live.role,
  };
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
    job_id: stage2cJob(),
    business: "emoro",
    target,
  });
  process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED = "true";
  process.env.STAGE2CD_APPROVED_SHA256S = sha(voidManifest);
  setGmailRouteTestHooks({ query: db.query });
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

  const fixtures = await buildStage2cdSessionFixtures(runId, "emporo_only");
  const seedManifest = JSON.stringify({
    kind: "stage2cd-controlled-session-approval",
    send_mode: "emporo_only",
    window_start: windowStart,
    window_end: windowEnd,
    org_id: "oro",
    code_sha: CODE_SHA,
    plan_sha256: planSha256ForSessionFixtures(fixtures),
    deployment_anchor: ANCHOR,
    recipient: "zhuyubskl@gmail.com",
    run_id: runId,
    target,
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
  const seedBody = await seeded.json() as { ok?: boolean; reason?: string; sessionId?: string; brands?: Array<{ business: string }> };
  assert.equal(seeded.status, 200, JSON.stringify(seedBody));
  assert.equal(seedBody.brands?.length, 1);
  assert.equal(seedBody.brands?.[0]?.business, "emporo");
  const sessionId = seedBody.sessionId ?? "";

  const bindTemplate = JSON.stringify({
    kind: "stage2cd-deployment-bind-approval",
    send_mode: "emporo_only",
    window_start: windowStart,
    window_end: windowEnd,
    org_id: "oro",
    code_sha: CODE_SHA,
    deployment_anchor: ANCHOR,
    recipient: "zhuyubskl@gmail.com",
    run_id: runId,
    session_id: "<SESSION_ID_FROM_CARD_C>",
    deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
    previous_deployment_id: "dpl_test_oldready",
    target,
  });
  const sendTemplate = JSON.stringify({
    kind: "stage2cd-controlled-send-approval",
    send_mode: "emporo_only",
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
  const bound = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
    mode: "bind_deployment",
    sessionId,
    approvalManifest: bindTemplate,
    approvalSha256: sha(bindTemplate),
  }));
  assert.equal(bound.status, 200, JSON.stringify(await bound.clone().json()));
  const authorized = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
    mode: "authorize_controlled_send",
    sessionId,
    approvalManifest: sendTemplate,
    approvalSha256: sha(sendTemplate),
  }));
  assert.equal(authorized.status, 200, JSON.stringify(await authorized.clone().json()));

  const baselineIds = Array.from({ length: 800 }, (_, index) => `baseline-${index}`);
  const gmail: GmailReconcileClient = {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages(req) {
      const sent = harness.sends > 0 ? ["gmail-emporo-1"] : [];
      const all = [...baselineIds, ...sent];
      const start = req.pageToken ? Number(req.pageToken) : 0;
      const slice = all.slice(start, start + 500);
      return { messages: slice.map((id) => ({ id })), nextPageToken: start + 500 < all.length ? String(start + 500) : null };
    },
    async getMessage(req) {
      if (harness.failReconcile) throw new Error("gmail_timeout");
      if (req.id.startsWith("baseline-")) throw new Error("baseline id fetched");
      const rows = await db.query<{ reconciliation_ref: string; subject: string }>(
        `SELECT reconciliation_ref, payload->>'subject' AS subject FROM platform.email_outbox
          WHERE business = 'emporo' AND payload->>'productionGmail' = 'true' ORDER BY updated_at DESC LIMIT 1`,
      );
      return {
        id: req.id,
        labelIds: ["SENT"],
        internalDate: String(Date.now()),
        payload: {
          headers: [
            { name: EMAIL_OUTBOX_REF_HEADER, value: rows[0]?.reconciliation_ref ?? "" },
            { name: "Message-ID", value: "<emporo-only@mail.gmail.com>" },
            { name: "From", value: productionSendAs("emporo").header },
            { name: "To", value: "zhuyubskl@gmail.com" },
            { name: "Subject", value: rows[0]?.subject ?? "" },
          ],
        },
      };
    },
  };
  setGmailRouteTestHooks({
    query: db.query,
    confirmSend: false,
    gmail,
    transport: {
      async send(_message, ctx) {
        const gate = await ctx.beforePost();
        if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
        harness.sends += 1;
        return { ok: true as const, providerMessageId: "gmail-emporo-1", threadId: "t1", httpStatus: 200 };
      },
    },
  });
  const pin = runScopedSessionFixtureIdentity(runId, "emporo");
  return { db, cookie, runId, sessionId, emporo: { jobId: pin.jobId, invoiceNumber: pin.invoiceNumber }, sends: harness.sends, failReconcile: harness.failReconcile };
}

async function runEmporo(harness: Harness) {
  return runDeterministicStage2cdSession({
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: harness.cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["--run"],
    brands: [{ business: "emporo", jobId: harness.emporo.jobId, invoiceNumber: harness.emporo.invoiceNumber, orgId: "oro", sessionId: harness.sessionId }],
    deps: {
      now: () => Date.now(),
      sleep: async (ms) => { await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))); },
      log: () => undefined,
      fetchJson: async ({ path, body }) => {
        const response = path.includes("/watchdog")
          ? await watchdogPost(request(path, harness.cookie, body ?? {}))
          : path.includes("/stage2cd")
            ? await stagePost(request(path, harness.cookie, body ?? {}))
            : await invoiceGmailPost(request(path, harness.cookie, body ?? {}));
        const parsed = await response.json() as Record<string, unknown>;
        if (body?.mode === "enqueue" && typeof parsed.outboxId === "string") {
          await harness.db.query(
            `UPDATE platform.email_outbox SET scheduled_send_at = clock_timestamp() - interval '1 second' WHERE id = $1::uuid`,
            [parsed.outboxId],
          );
          const past = new Date(Date.now() - 1000).toISOString();
          parsed.scheduledSendAt = past;
          if (parsed.row && typeof parsed.row === "object") {
            (parsed.row as Record<string, unknown>).scheduledSendAt = past;
          }
        }
        return { status: response.status, body: parsed };
      },
    },
  });
}

test("emporo-only runner sends once through real routes with confirmSend off and no injected clock", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      setGmailRouteTestHooks({ query: db.query });
      const preflight = await stageGet(request("/internal/api/platform/stage2cd", await signSession("pat.z@orosvc.com", "Pat")));
      const preflightBody = await preflight.json() as { strictReconcile?: { ok?: boolean } };
      assert.equal(preflightBody.strictReconcile?.ok, true);
      const harness = await prepareEmporoOnly(db, "emporo-only-happy", state);
      const started = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(started.status, 200, JSON.stringify(await started.clone().json()));
      const receipt = await runEmporo(harness);
      assert.equal(receipt.ok, true, `${receipt.reason} ${JSON.stringify(receipt)}`);
      assert.equal(receipt.brands.length, 1);
      assert.equal(receipt.sessionClosed, true);
      assert.equal(state.sends, 1);
      const receiptEvidence = receipt.brands[0]?.baselineEvidence as { baselineIdCount?: number; newIdCount?: number } | undefined;
      assert.equal(receiptEvidence?.baselineIdCount, 800);
      assert.equal(receiptEvidence?.newIdCount, 1);
      const session = await db.query<{ status: string }>(
        `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
        [harness.sessionId],
      );
      assert.equal(session[0]?.status, "closed");
      const recipient = await db.query<{ to_header: string }>(
        `SELECT payload->>'to' AS to_header FROM platform.email_outbox WHERE business = 'emporo' AND status = 'sent'`,
      );
      assert.equal(recipient[0]?.to_header, "zhuyubskl@gmail.com");
      const gates = await db.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
        `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid ORDER BY business`,
        [harness.sessionId],
      );
      assert.equal(gates.find((row) => row.business === "emoro")?.revoked, true);
      assert.equal(gates.find((row) => row.business === "emoro")?.send_enabled, false);
      const emoroRows = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_send_approval WHERE business = 'emoro' AND invoice_number = $1`,
        [runScopedSessionFixtureIdentity(harness.runId, "emoro").invoiceNumber],
      );
      assert.equal(emoroRows[0]?.n, 0);
      const evidence = await db.query<{ payload: { baselineEvidence?: { baselineIdCount?: number; newIdCount?: number } } }>(
        `SELECT payload FROM platform.email_outbox WHERE business = 'emporo' AND status = 'sent'`,
      );
      assert.equal(evidence[0]?.payload.baselineEvidence?.baselineIdCount, 800);
      assert.equal(evidence[0]?.payload.baselineEvidence?.newIdCount, 1);
      const second = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(second.status, 409);
    });
  } finally {
    await db.close();
  }
});

test("emporo-only session rejects an Emoro send before any Emoro approval or outbox", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-emoro-reject", state);
      const emoro = runScopedSessionFixtureIdentity(harness.runId, "emoro");
      const ledgerBefore = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_gmail_send_attempt_ledger WHERE business = 'emoro'`,
      );
      const opened = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "gate",
        orgId: "oro",
        business: "emoro",
        jobId: emoro.jobId,
        invoiceNumber: emoro.invoiceNumber,
        sessionId: harness.sessionId,
        enabled: true,
        sessionDeadline: new Date(Date.now() + 10 * 60_000).toISOString(),
      }));
      assert.equal(opened.status, 404);
      assert.equal((await opened.json() as { reason?: string }).reason, "invoice_record_required");
      const approved = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "approve",
        jobId: emoro.jobId,
        invoiceNumber: emoro.invoiceNumber,
        orgId: "oro",
        business: "emoro",
        sessionId: harness.sessionId,
      }));
      assert.equal(approved.status, 404);
      assert.equal((await approved.json() as { reason?: string }).reason, "invoice_record_required");
      const { assertEmporoOnlyBrandAllowed } = await import("@/lib/platform/gmail-production/emporo-only");
      const brand = await assertEmporoOnlyBrandAllowed({ query: db.query, sessionId: harness.sessionId, business: "emoro" });
      assert.equal(brand.ok, false);
      assert.equal(brand.ok ? "" : brand.reason, "emporo_only_brand_rejected");
      const counts = await db.query<{ approvals: number; outboxes: number }>(
        `SELECT
           (SELECT count(*)::int FROM platform.invoice_send_approval WHERE business = 'emoro' AND invoice_number = $1) AS approvals,
           (SELECT count(*)::int FROM platform.email_outbox WHERE business = 'emoro' AND payload->>'invoiceNumber' = $1) AS outboxes`,
        [emoro.invoiceNumber],
      );
      const ledgerAfter = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_gmail_send_attempt_ledger WHERE business = 'emoro'`,
      );
      assert.equal(counts[0]?.approvals, 0);
      assert.equal(counts[0]?.outboxes, 0);
      assert.equal(ledgerAfter[0]?.n, ledgerBefore[0]?.n);
      assert.equal(state.sends, 0);
    });
  } finally {
    await db.close();
  }
});

test("emporo-only strict guard failures block seed, runner start, and claim", async () => {
  const cases = [
    { INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "false" },
    { INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_readonly_query" },
    { INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.readonly" },
    { INVOICE_GMAIL_PRODUCTION_MAILBOX: "other@orosvc.com" },
  ];
  for (const [index, patch] of cases.entries()) {
    const db = await openPg();
    try {
      await withEnv(db, patch, async () => {
        await seedLegacy(db);
        const cookie = await signSession("pat.z@orosvc.com", "Pat");
        const runId = `emporo-only-guard-${index}`;
        const fixtures = await buildStage2cdSessionFixtures(runId, "emporo_only");
        const target = await liveTarget(db);
        const seedManifest = JSON.stringify({
          kind: "stage2cd-controlled-session-approval",
          send_mode: "emporo_only",
          window_start: new Date(Date.now() - 60_000).toISOString(),
          window_end: new Date(Date.now() + 60 * 60_000).toISOString(),
          org_id: "oro",
          code_sha: CODE_SHA,
          plan_sha256: planSha256ForSessionFixtures(fixtures),
          deployment_anchor: ANCHOR,
          recipient: "zhuyubskl@gmail.com",
          run_id: runId,
          target,
          fixtures: fixtures.map((fixture) => ({
            invoice_number: fixture.invoiceNumber,
            business: fixture.business,
            job_id: fixture.jobId,
            notion_id: fixture.notionId,
            tax_sha256: fixture.taxSha256,
            companion_sha256: fixture.companionSha256,
          })),
        });
        process.env.STAGE2CD_APPROVED_SHA256S = sha(seedManifest);
        setGmailRouteTestHooks({ query: db.query });
        const seeded = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
          mode: "seed_session",
          approvalManifest: seedManifest,
          approvalSha256: sha(seedManifest),
        }));
        assert.equal(seeded.status, 409);
        assert.equal((await seeded.json() as { reason?: string }).reason, "strict_reconcile_guard_failed");
        const preflight = await stageGet(request("/internal/api/platform/stage2cd", cookie));
        assert.equal((await preflight.json() as { strictReconcile?: { ok?: boolean } }).strictReconcile?.ok, false);
      });
    } finally {
      await db.close();
    }
  }
});

test("emporo-only reconcile failure locks back and does not retry", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: true };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-reconcile-fail", state);
      const started = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(started.status, 200);
      const receipt = await runEmporo(harness);
      assert.equal(receipt.ok, false);
      assert.equal(receipt.backupCloseOnly, true);
      assert.equal(state.sends, 1);
      const session = await db.query<{ status: string }>(
        `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
        [harness.sessionId],
      );
      assert.equal(session[0]?.status === "closed" || session[0]?.status === "revoked", true);
      const retry = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(retry.status, 409);
    });
  } finally {
    await db.close();
  }
});

test("emporo-only runner start and claim fail closed when the mailbox guard is wrong", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-claim-guard", state);
      process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX = "other@orosvc.com";
      const started = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(started.status, 409);
      assert.equal((await started.json() as { reason?: string }).reason, "strict_reconcile_guard_failed");
      process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX = "pat.z@orosvc.com";
      const opened = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "gate",
        orgId: "oro",
        business: "emporo",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        sessionId: harness.sessionId,
        sendEnabled: true,
        sessionDeadline: new Date(Date.now() + 10 * 60_000).toISOString(),
      }));
      assert.equal(opened.status, 200, JSON.stringify(await opened.clone().json()));
      const approved = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "approve",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
      }));
      assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
      const approvalId = (await approved.json() as { approvalId: string }).approvalId;
      const queued = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "enqueue",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
        approvalId,
      }));
      assert.equal(queued.status, 200, JSON.stringify(await queued.clone().json()));
      const outboxId = (await queued.json() as { outboxId: string }).outboxId;
      await db.query(`UPDATE platform.email_outbox SET scheduled_send_at = clock_timestamp() - interval '1 second' WHERE id = $1::uuid`, [outboxId]);
      process.env.INVOICE_GMAIL_PRODUCTION_MAILBOX = "other@orosvc.com";
      const claimed = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "send",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
        approvalId,
        outboxId,
      }));
      assert.equal(claimed.status, 409);
      assert.equal((await claimed.json() as { reason?: string }).reason, "strict_reconcile_guard_failed");
      const row = await db.query<{ status: string; claimed_at: string | null }>(
        `SELECT status, claimed_at FROM platform.email_outbox WHERE id = $1::uuid`,
        [outboxId],
      );
      assert.equal(row[0]?.status, "queued");
      assert.equal(row[0]?.claimed_at, null);
      assert.equal(state.sends, 0);
    });
  } finally {
    await db.close();
  }
});

test("send mode parser treats only an absent field as dual-brand", async () => {
  const { parseStage2cdSendMode } = await import("@/lib/platform/gmail-production/emporo-only");
  assert.equal(parseStage2cdSendMode(undefined), "dual_brand");
  assert.equal(parseStage2cdSendMode("dual_brand"), "dual_brand");
  assert.equal(parseStage2cdSendMode("emporo_only"), "emporo_only");
  assert.equal(parseStage2cdSendMode(""), null);
  assert.equal(parseStage2cdSendMode(" "), null);
  assert.equal(parseStage2cdSendMode(null), null);
  assert.equal(parseStage2cdSendMode(1), null);
});

test("emporo-only bind rejects a dual-brand send mode", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-mode-mismatch", state);
      const windowStart = new Date(Date.now() - 60_000).toISOString();
      const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
      const target = await liveTarget(db);
      const bindTemplate = JSON.stringify({
        kind: "stage2cd-deployment-bind-approval",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: harness.runId,
        session_id: "<SESSION_ID_FROM_CARD_C>",
        deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
        previous_deployment_id: "dpl_test_oldready",
        target,
      });
      process.env.STAGE2CD_APPROVED_SHA256S = `${process.env.STAGE2CD_APPROVED_SHA256S},${sha(bindTemplate)}`;
      const bound = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, {
        mode: "bind_deployment",
        sessionId: harness.sessionId,
        approvalManifest: bindTemplate,
        approvalSha256: sha(bindTemplate),
      }));
      assert.equal(bound.status, 409);
      assert.equal((await bound.json() as { reason?: string }).reason, "send_mode_mismatch");
    });
  } finally {
    await db.close();
  }
});

test("unreadable session mode fails closed before runner start", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-null-mode", state);
      await db.query(`DELETE FROM platform.invoice_gmail_session_fixture WHERE session_id = $1::uuid`, [harness.sessionId]);
      const started = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(started.status, 409);
      assert.equal((await started.json() as { reason?: string }).reason, "session_mode_unreadable");
      const { resolveControlledSyntheticFixtures } = await import("@/lib/platform/gmail-production/synthetic-fixtures");
      const fixtures = await resolveControlledSyntheticFixtures({ query: db.query, invoiceNumber: harness.emporo.invoiceNumber });
      assert.equal(fixtures.length, 0);
    });
  } finally {
    await db.close();
  }
});

test("runner rejects a single-brand Emoro plan", async () => {
  const receipt = await runDeterministicStage2cdSession({
    env: { STAGE2CD_BROWSER_SESSION: "1", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["--run"],
    brands: [{
      business: "emoro",
      jobId: "stage2cd-deadbeef-emoro",
      invoiceNumber: "TEST_INV_R1000000001",
      orgId: "oro",
      sessionId: "11111111-1111-4111-8111-111111111111",
    }],
    deps: {
      now: () => Date.now(),
      sleep: async () => undefined,
      log: () => undefined,
      fetchJson: async () => ({ status: 500, body: {} }),
    },
  });
  assert.equal(receipt.ok, false);
  assert.equal(receipt.reason, "emporo_only_brand_required");
  assert.equal(receipt.backupCloseOnly, false);
});

test("second approve and send on the same Emporo fixture are rejected", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-only-second-send", state);
      const opened = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "gate",
        orgId: "oro",
        business: "emporo",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        sessionId: harness.sessionId,
        sendEnabled: true,
        sessionDeadline: new Date(Date.now() + 10 * 60_000).toISOString(),
      }));
      assert.equal(opened.status, 200, JSON.stringify(await opened.clone().json()));
      const approveBody = {
        mode: "approve",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
      };
      const approved = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, approveBody));
      assert.equal(approved.status, 200, JSON.stringify(await approved.clone().json()));
      const approvalId = (await approved.json() as { approvalId: string }).approvalId;
      const secondApprove = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, approveBody));
      assert.equal(secondApprove.status, 409);
      assert.equal((await secondApprove.json() as { reason?: string }).reason, "synthetic_authorization_consumed");
      const queued = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "enqueue",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
        approvalId,
      }));
      assert.equal(queued.status, 200, JSON.stringify(await queued.clone().json()));
      const outboxId = (await queued.json() as { outboxId: string }).outboxId;
      await db.query(`UPDATE platform.email_outbox SET scheduled_send_at = clock_timestamp() - interval '1 second' WHERE id = $1::uuid`, [outboxId]);
      const sendBody = {
        mode: "send",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
        approvalId,
        outboxId,
      };
      const sent = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, sendBody));
      assert.equal(sent.status, 409);
      assert.equal((await sent.json() as { deliveryState?: string }).deliveryState, "accepted_unverified");
      const reconciled = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, {
        mode: "reconcile",
        jobId: harness.emporo.jobId,
        invoiceNumber: harness.emporo.invoiceNumber,
        orgId: "oro",
        business: "emporo",
        sessionId: harness.sessionId,
        outboxId,
      }));
      assert.equal(reconciled.status, 200, JSON.stringify(await reconciled.clone().json()));
      const secondSend = await invoiceGmailPost(request("/internal/api/platform/invoice-gmail", harness.cookie, sendBody));
      assert.equal(secondSend.status, 409);
      assert.equal((await secondSend.json() as { reason?: string }).reason, "not_queued");
      assert.equal(state.sends, 1);
    });
  } finally {
    await db.close();
  }
});

test("emporo-only flow runs with only the temporary window vars and no legacy void", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      delete process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED;
      await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "stage2-backup-close-only" });
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const runId = "emporo-only-no-void";
      const windowStart = new Date(Date.now() - 60_000).toISOString();
      const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
      const target = await liveTarget(db);
      const fixtures = await buildStage2cdSessionFixtures(runId, "emporo_only");
      const seedManifest = JSON.stringify({
        kind: "stage2cd-controlled-session-approval",
        send_mode: "emporo_only",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        plan_sha256: planSha256ForSessionFixtures(fixtures),
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: runId,
        target,
        fixtures: fixtures.map((fixture) => ({
          invoice_number: fixture.invoiceNumber,
          business: fixture.business,
          job_id: fixture.jobId,
          notion_id: fixture.notionId,
          tax_sha256: fixture.taxSha256,
          companion_sha256: fixture.companionSha256,
        })),
      });
      process.env.STAGE2CD_APPROVED_SHA256S = sha(seedManifest);
      setGmailRouteTestHooks({ query: db.query });
      const seeded = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "seed_session",
        approvalManifest: seedManifest,
        approvalSha256: sha(seedManifest),
      }));
      const seedBody = await seeded.json() as { ok?: boolean; reason?: string; sessionId?: string };
      assert.equal(seeded.status, 200, JSON.stringify(seedBody));
      assert.notEqual(process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED, "true");
      const sessionId = seedBody.sessionId ?? "";
      const bindTemplate = JSON.stringify({
        kind: "stage2cd-deployment-bind-approval",
        send_mode: "emporo_only",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: runId,
        session_id: "<SESSION_ID_FROM_CARD_C>",
        deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
        previous_deployment_id: "dpl_test_oldready",
        target,
      });
      const sendTemplate = JSON.stringify({
        kind: "stage2cd-controlled-send-approval",
        send_mode: "emporo_only",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        session_id: "<SESSION_ID_FROM_CARD_C>",
        deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
      });
      process.env.STAGE2CD_APPROVED_SHA256S = [sha(seedManifest), sha(bindTemplate), sha(sendTemplate)].join(",");
      const bound = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "bind_deployment",
        sessionId,
        approvalManifest: bindTemplate,
        approvalSha256: sha(bindTemplate),
      }));
      assert.equal(bound.status, 200, JSON.stringify(await bound.clone().json()));
      const authorized = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "authorize_controlled_send",
        sessionId,
        approvalManifest: sendTemplate,
        approvalSha256: sha(sendTemplate),
      }));
      assert.equal(authorized.status, 200, JSON.stringify(await authorized.clone().json()));
      const pin = runScopedSessionFixtureIdentity(runId, "emporo");
      const baselineIds = Array.from({ length: 800 }, (_, index) => `baseline-${index}`);
      setGmailRouteTestHooks({
        query: db.query,
        confirmSend: false,
        gmail: {
          async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
          async listMessages(req) {
            const sent = state.sends > 0 ? ["gmail-emporo-1"] : [];
            const all = [...baselineIds, ...sent];
            const start = req.pageToken ? Number(req.pageToken) : 0;
            const slice = all.slice(start, start + 500);
            return { messages: slice.map((id) => ({ id })), nextPageToken: start + 500 < all.length ? String(start + 500) : null };
          },
          async getMessage(req) {
            if (req.id.startsWith("baseline-")) throw new Error("baseline id fetched");
            const rows = await db.query<{ reconciliation_ref: string; subject: string }>(
              `SELECT reconciliation_ref, payload->>'subject' AS subject FROM platform.email_outbox
                WHERE business = 'emporo' AND payload->>'productionGmail' = 'true' ORDER BY updated_at DESC LIMIT 1`,
            );
            return {
              id: req.id,
              labelIds: ["SENT"],
              internalDate: String(Date.now()),
              payload: {
                headers: [
                  { name: EMAIL_OUTBOX_REF_HEADER, value: rows[0]?.reconciliation_ref ?? "" },
                  { name: "Message-ID", value: "<emporo-only@mail.gmail.com>" },
                  { name: "From", value: productionSendAs("emporo").header },
                  { name: "To", value: "zhuyubskl@gmail.com" },
                  { name: "Subject", value: rows[0]?.subject ?? "" },
                ],
              },
            };
          },
        },
        transport: {
          async send(_message, ctx) {
            const gate = await ctx.beforePost();
            if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
            state.sends += 1;
            return { ok: true as const, providerMessageId: "gmail-emporo-1", threadId: "t1", httpStatus: 200 };
          },
        },
      });
      const harness: Harness = {
        db,
        cookie,
        runId,
        sessionId,
        emporo: { jobId: pin.jobId, invoiceNumber: pin.invoiceNumber },
        sends: 0,
        failReconcile: false,
      };
      const started = await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }));
      assert.equal(started.status, 200, JSON.stringify(await started.clone().json()));
      const receipt = await runEmporo(harness);
      assert.equal(receipt.ok, true, `${receipt.reason} ${JSON.stringify(receipt)}`);
      assert.equal(receipt.sessionClosed, true);
      assert.equal(state.sends, 1);
    });
  } finally {
    await db.close();
  }
});

test("dual-brand session rejects an Emporo-only runner plan before any send", async () => {
  const db = await openPg();
  try {
    await withEnv(db, {}, async () => {
      await seedLegacy(db);
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const runId = "dual-reject-emporo-plan";
      const windowStart = new Date(Date.now() - 60_000).toISOString();
      const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
      const target = await liveTarget(db);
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
        target,
      });
      process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED = "true";
      process.env.STAGE2CD_APPROVED_SHA256S = sha(voidManifest);
      setGmailRouteTestHooks({ query: db.query });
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
      const fixtures = await buildStage2cdSessionFixtures(runId);
      const seedManifest = JSON.stringify({
        kind: "stage2cd-controlled-session-approval",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        plan_sha256: planSha256ForSessionFixtures(fixtures),
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: runId,
        target,
        fixtures: fixtures.map((fixture) => ({
          invoice_number: fixture.invoiceNumber,
          business: fixture.business,
          job_id: fixture.jobId,
          notion_id: fixture.notionId,
          tax_sha256: fixture.taxSha256,
          companion_sha256: fixture.companionSha256,
        })),
      });
      const bindTemplate = JSON.stringify({
        kind: "stage2cd-deployment-bind-approval",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: runId,
        session_id: "<SESSION_ID_FROM_CARD_C>",
        deployment_id: "<NEW_READY_DEPLOYMENT_ID_FROM_D1>",
        previous_deployment_id: "dpl_test_oldready",
        target,
      });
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
      const seeded = await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "seed_session",
        approvalManifest: seedManifest,
        approvalSha256: sha(seedManifest),
      }));
      const seedBody = await seeded.json() as { sessionId?: string; brands?: Array<{ business: "emoro" | "emporo"; jobId: string; invoiceNumber: string; orgId: string; sessionId: string }> };
      assert.equal(seeded.status, 200, JSON.stringify(seedBody));
      const sessionId = seedBody.sessionId ?? "";
      assert.equal((await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "bind_deployment", sessionId, approvalManifest: bindTemplate, approvalSha256: sha(bindTemplate),
      }))).status, 200);
      assert.equal((await stagePost(request("/internal/api/platform/stage2cd", cookie, {
        mode: "authorize_controlled_send", sessionId, approvalManifest: sendTemplate, approvalSha256: sha(sendTemplate),
      }))).status, 200);
      assert.equal((await stagePost(request("/internal/api/platform/stage2cd", cookie, { mode: "runner_start", sessionId }))).status, 200);
      const emporo = seedBody.brands?.find((brand) => brand.business === "emporo");
      assert.ok(emporo);
      let sends = 0;
      const receipt = await runDeterministicStage2cdSession({
        env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
        argv: ["--run"],
        brands: [emporo!],
        deps: {
          now: () => Date.now(),
          sleep: async (ms) => { await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))); },
          log: () => undefined,
          fetchJson: async ({ path, body }) => {
            if (body?.mode === "send") sends += 1;
            const response = path.includes("/watchdog")
              ? await watchdogPost(request(path, cookie, body ?? {}))
              : path.includes("/stage2cd")
                ? await stagePost(request(path, cookie, body ?? {}))
                : await invoiceGmailPost(request(path, cookie, body ?? {}));
            return { status: response.status, body: await response.json() as Record<string, unknown> };
          },
        },
      });
      assert.equal(receipt.ok, false);
      assert.equal(receipt.reason, "session_plan_mismatch");
      assert.equal(sends, 0);
      const gates = await db.query<{ send_enabled: boolean; revoked: boolean }>(
        `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`,
        [sessionId],
      );
      assert.equal(gates.length, 2);
      assert.equal(gates.every((gate) => gate.send_enabled === false && gate.revoked === true), true);
    });
  } finally {
    await db.close();
  }
});

test("Emporo-only session rejects a dual-brand runner plan before any send", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-reject-dual-plan", state);
      assert.equal((await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }))).status, 200);
      const emoro = runScopedSessionFixtureIdentity(harness.runId, "emoro");
      const receipt = await runDeterministicStage2cdSession({
        env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: harness.cookie, STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
        argv: ["--run"],
        brands: [
          { business: "emoro", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber, orgId: "oro", sessionId: harness.sessionId },
          { business: "emporo", jobId: harness.emporo.jobId, invoiceNumber: harness.emporo.invoiceNumber, orgId: "oro", sessionId: harness.sessionId },
        ],
        deps: {
          now: () => Date.now(),
          sleep: async (ms) => { await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))); },
          log: () => undefined,
          fetchJson: async ({ path, body }) => {
            const response = path.includes("/watchdog")
              ? await watchdogPost(request(path, harness.cookie, body ?? {}))
              : path.includes("/stage2cd")
                ? await stagePost(request(path, harness.cookie, body ?? {}))
                : await invoiceGmailPost(request(path, harness.cookie, body ?? {}));
            return { status: response.status, body: await response.json() as Record<string, unknown> };
          },
        },
      });
      assert.equal(receipt.ok, false);
      assert.equal(receipt.reason, "session_plan_mismatch");
      assert.equal(state.sends, 0);
      const gates = await db.query<{ send_enabled: boolean; revoked: boolean }>(
        `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`,
        [harness.sessionId],
      );
      assert.equal(gates.every((gate) => gate.send_enabled === false && gate.revoked === true), true);
    });
  } finally {
    await db.close();
  }
});

test("missing session fixtures cannot produce a successful runner close", async () => {
  const db = await openPg();
  const state = { sends: 0, failReconcile: false };
  try {
    await withEnv(db, {}, async () => {
      const harness = await prepareEmporoOnly(db, "emporo-missing-fixtures", state);
      await db.query(`DELETE FROM platform.invoice_gmail_session_fixture WHERE session_id = $1::uuid`, [harness.sessionId]);
      const plan = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "session_plan", sessionId: harness.sessionId }));
      assert.equal(plan.status, 409);
      assert.equal((await plan.json() as { reason?: string }).reason, "session_mode_unreadable");
      const started = await stagePost(request("/internal/api/platform/stage2cd", harness.cookie, { mode: "runner_start", sessionId: harness.sessionId }));
      assert.equal(started.status, 409);
      assert.equal((await started.json() as { reason?: string }).reason, "session_mode_unreadable");
      const receipt = await runEmporo(harness);
      assert.equal(receipt.ok, false);
      assert.equal(state.sends, 0);
    });
  } finally {
    await db.close();
  }
});

test("dual-brand session still seeds two fixtures and both brands", async () => {
  const db = await openPg();
  try {
    await withEnv(db, {}, async () => {
      await seedLegacy(db);
      const cookie = await signSession("pat.z@orosvc.com", "Pat");
      const runId = "dual-brand-regression";
      const windowStart = new Date(Date.now() - 60_000).toISOString();
      const windowEnd = new Date(Date.now() + 60 * 60_000).toISOString();
      const target = await liveTarget(db);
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
        target,
      });
      process.env.INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED = "true";
      process.env.STAGE2CD_APPROVED_SHA256S = sha(voidManifest);
      setGmailRouteTestHooks({ query: db.query });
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
      const fixtures = await buildStage2cdSessionFixtures(runId);
      const seedManifest = JSON.stringify({
        kind: "stage2cd-controlled-session-approval",
        window_start: windowStart,
        window_end: windowEnd,
        org_id: "oro",
        code_sha: CODE_SHA,
        plan_sha256: planSha256ForSessionFixtures(fixtures),
        deployment_anchor: ANCHOR,
        recipient: "zhuyubskl@gmail.com",
        run_id: runId,
        target,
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
      const body = await seeded.json() as { brands?: unknown[]; sessionId?: string };
      assert.equal(seeded.status, 200, JSON.stringify(body));
      assert.equal(body.brands?.length, 2);
      const fixturesDb = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_gmail_session_fixture WHERE session_id = $1::uuid`,
        [body.sessionId],
      );
      assert.equal(fixturesDb[0]?.n, 2);
    });
  } finally {
    await db.close();
  }
});
