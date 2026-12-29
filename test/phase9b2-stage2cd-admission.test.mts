import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { buildStage2cFixtures, buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { enqueueProductionGmailSend } from "@/lib/platform/gmail-production/production-send";
import { voidAbortedSessionQueuedOutbox, voidNeverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { planSha256ForSessionFixtures, runControlledSessionSeed } from "@/lib/platform/gmail-production/session-recovery";
import { writeSessionSendGate, finalizeControlledSession } from "@/lib/platform/gmail-production/session-gate";
import { closeBothBrandsOnFatalSend } from "@/lib/platform/gmail-production/watchdog";
import { LEGACY_ABORTED_S901_OUTBOX_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069 } from "@/lib/platform/gmail-production/production-safe-entry";
import { STAGE2_LOCK_ORDER } from "@/lib/platform/gmail-production/lock-order";
import { authorizeControlledSend, bindSessionDeployment, detectAdmissionSchemaStatus } from "@/lib/platform/gmail-production/admission";
import { d3Manifest, readyControlPlane } from "./stage2cd-evidence";
import { parseVercelDeploymentResponse } from "@/lib/platform/gmail-production/deployment-evidence";
import { readRuntimeCodeSha, readRuntimeDeploymentId, runtimeIdentityMismatch } from "@/lib/platform/gmail-production/admission";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";
import { handleInvoiceGmailWatchdogRequest } from "@/lib/platform/gmail-production/watchdog";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CODE_SHA = "ab".repeat(20);
const ANCHOR = "isolated-admission-anchor";
const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED: "true",
  STAGE2CD_DEPLOYMENT_ANCHOR: ANCHOR,
  STAGE2CD_CODE_SHA: CODE_SHA,
  STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

function admission(label: string) {
  const approvalBytes = Buffer.from(label);
  return {
    approvalBytes,
    approvalSha256: createHash("sha256").update(approvalBytes).digest("hex"),
    windowStart: new Date(Date.now() - 60_000).toISOString(),
    windowEnd: new Date(Date.now() + 60 * 60_000).toISOString(),
    codeSha: CODE_SHA,
    deploymentAnchor: ANCHOR,
  };
}

function armDeploymentEvidence(deploymentId = "dpl_test_ready", previousDeploymentId = "dpl_test_oldready") {
  process.env.STAGE2CD_DEPLOYMENT_ID = deploymentId;
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_ID = previousDeploymentId;
  process.env.STAGE2CD_DEPLOYMENT_STATE = "READY";
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_STATE = "READY";
  process.env.STAGE2CD_DEPLOYMENT_SHA = CODE_SHA;
  process.env.STAGE2CD_PREVIOUS_DEPLOYMENT_SHA = CODE_SHA;
  process.env.STAGE2CD_DEPLOYMENT_ANCHOR = ANCHOR;
  process.env.STAGE2CD_CODE_SHA = CODE_SHA;
}

async function openPg(with070 = true) {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
  await db.query(
    `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
     VALUES ($1, $2, 'isolated-test', '069')
     ON CONFLICT (migration_id) DO NOTHING`,
    ["069_phase9b2_stage2cd_session_recovery.sql", computeMigrationChecksum(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url)))],
  );
  if (with070) {
    await db.query(migrationSql("070_phase9b2_stage2cd_production_admission.sql"));
    await db.query(
      `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
       VALUES ($1, $2, 'isolated-test', '070')
       ON CONFLICT (migration_id) DO NOTHING`,
      ["070_phase9b2_stage2cd_production_admission.sql", computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url)))],
    );
  }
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
  await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "stage2-backup-close-only" });
}

test("seed requires approval bytes and rejects idempotent hash mismatch", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const missingFields = admission("admission-run-1");
    const missing = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "admission-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("admission-run-1")),
      ...missingFields,
      approvalBytes: undefined,
    });
    assert.equal(missing.reason, "approval_bytes_required");
    const first = admission("admission-run-1");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "admission-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("admission-run-1")),
      ...first,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const mismatch = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "admission-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("admission-run-1")),
      ...admission("admission-run-other"),
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, "approval_sha256_mismatch");
    const replay = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "admission-run-1",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("admission-run-1")),
      ...first,
    });
    assert.equal(replay.ok, true, replay.reason);
    assert.equal(replay.idempotent, true);
  } finally {
    await db.close();
  }
});

test("session approve and gate open enforce the persisted DB-clock window", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const fields = admission("window-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "window-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("window-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    await db.query(
      `UPDATE platform.invoice_gmail_controlled_session
          SET window_end = clock_timestamp() - interval '1 minute'
        WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    const fixture = (await buildStage2cdSessionFixtures("window-run")).find((item) => item.business === "emoro")!;
    const opened = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(opened.ok, false);
    if (!opened.ok) assert.equal(opened.reason, "approval_window_closed");
    void fixture;
  } finally {
    await db.close();
  }
});

test("HTTP void requires owner, raw manifest hash, and open window", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
  try {
    await seedLegacy(db);
    const staff = await handleInvoiceGmailRequest({
      session: { email: "staff@orosvc.com", name: "Staff" },
      query: db.query,
      env: ENABLED,
      body: { mode: "void_legacy_queued", jobId: "stage2c-synthetic-emoro", invoiceNumber: "TEST_INV_S901", outboxId: LEGACY_ABORTED_S901_OUTBOX_ID, authorized: true },
    });
    assert.equal(staff.status, 403);
    const missing = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: ENABLED,
      body: { mode: "void_legacy_queued", jobId: "stage2c-synthetic-emoro", invoiceNumber: "TEST_INV_S901", outboxId: LEGACY_ABORTED_S901_OUTBOX_ID, authorized: true },
    });
    assert.equal(missing.status, 400);
    const body = await missing.json() as { reason?: string };
    assert.equal(body.reason, "approval_manifest_required");
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("session_close rejects a signed-in staff user", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
  try {
    await seedLegacy(db);
    const fields = admission("close-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "close-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("close-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const fixture = (await buildStage2cdSessionFixtures("close-run")).find((item) => item.business === "emoro")!;
    const denied = await handleInvoiceGmailRequest({
      session: { email: "staff@orosvc.com", name: "Staff" },
      query: db.query,
      env: ENABLED,
      body: {
        mode: "session_close",
        sessionId: seeded.sessionId,
        jobId: fixture.jobId,
        invoiceNumber: fixture.invoiceNumber,
      },
    });
    assert.equal(denied.status, 403);
    const still = await db.query<{ status: string }>(
      `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(still[0]?.status, "seeded");
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("documented lock order is encoded in production send, approve, and watchdog sources", () => {
  assert.equal(STAGE2_LOCK_ORDER, "advisory lock → session row → gates in fixed business order → outbox/barrier");
  const send = readFileSync(new URL("../src/lib/platform/gmail-production/production-send.ts", import.meta.url), "utf8");
  const approve = readFileSync(new URL("../src/lib/platform/gmail-production/send-window.ts", import.meta.url), "utf8");
  const watchdog = readFileSync(new URL("../src/lib/platform/gmail-production/watchdog.ts", import.meta.url), "utf8");
  const sendLock = send.indexOf("await acquireStage2AdvisoryLock(tx)");
  const sendSession = send.indexOf("await lockControlledSessionRow(tx, sessionId)");
  const sendLegacy = send.indexOf("await lockLegacyGatesInBusinessOrder(tx, input.orgId)");
  const sendSessionGates = send.indexOf("await lockSessionGatesInBusinessOrder(tx, sessionId)");
  assert.equal(sendLock < sendSession && sendSession < sendLegacy && sendLegacy < sendSessionGates, true);
  const approveBudget = approve.slice(approve.indexOf("async function checkBudgetOnTx"));
  assert.equal(approveBudget.includes("STAGE2_ADVISORY_LOCK"), true);
  assert.equal(approveBudget.indexOf("STAGE2_ADVISORY_LOCK") < approveBudget.indexOf("FOR UPDATE"), true);
  const watchdogTick = watchdog.slice(watchdog.indexOf("export async function runOnlineAutoLockbackWatchdog"));
  assert.equal(watchdogTick.includes("await acquireStage2AdvisoryLock(tx)"), true);
  assert.equal(watchdogTick.indexOf("await lockControlledSessionRow") < watchdogTick.indexOf("await lockLegacyGatesInBusinessOrder"), true);
});

test("third-layer close-only SQL and post-check run on real PostgreSQL", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const fields = admission("emergency-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "emergency-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("emergency-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    armDeploymentEvidence();
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "emergency-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(CODE_SHA),
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      approvalSha256: admission("emergency-bind").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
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
    await db.query(readFileSync(new URL("../docs/stage2-offline-pack/emergency-session-close-only.sql", import.meta.url), "utf8"));
    const post = readFileSync(new URL("../docs/stage2-offline-pack/emergency-session-close-only-postcheck.sql", import.meta.url), "utf8");
    const statements = post
      .split(";")
      .map((item) => item.replace(/--.*$/gm, "").trim())
      .filter((item) => item.startsWith("SELECT"));
    assert.equal(statements.length, 3);
    const legacy = await db.query<{ send_enabled: boolean; revoked: boolean }>(statements[0]!);
    assert.equal(legacy.every((row) => row.send_enabled === false && row.revoked === true), true);
    const sessionGates = await db.query<{ send_enabled: boolean; revoked: boolean }>(statements[1]!);
    assert.equal(sessionGates.every((row) => row.send_enabled === false && row.revoked === true), true);
    const sessions = await db.query<{ status: string }>(statements[2]!);
    assert.equal(sessions.every((row) => row.status === "revoked" || row.status === "closed"), true);
  } finally {
    await db.close();
  }
});

test("069 single-transaction apply registers the ledger and lock_timeout fails closed", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    for (const migrationId of PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069) {
      if (migrationId !== "056_email_outbox_invoice_lifecycle.sql"
        && migrationId !== "063_schema_migration_ledger.sql"
        && migrationId !== "064_invoice_lifecycle_backfill_audit.sql"
        && migrationId !== "065_invoice_lifecycle_backfill.sql"
        && migrationId !== "066_invoice_lifecycle_atomic_write.sql"
        && migrationId !== "067_a9b2_gmail_anti_duplication.sql") {
        await db.query(migrationSql(migrationId));
      }
      await db.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ($1, $2, 'isolated-test', 'pre-069')
         ON CONFLICT (migration_id) DO NOTHING`,
        [migrationId, computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url)))],
      );
    }
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_by)
       VALUES ('oro','emoro',false,true,'test'), ('oro','emporo',false,true,'test')
       ON CONFLICT (org_id, business) DO UPDATE SET send_enabled = false, revoked = true`,
    );
    const codeSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const parsed = new URL(db.url);
    const approval = {
      kind: "stage2cd-apply-069-approval",
      window_start: new Date(Date.now() - 60_000).toISOString(),
      window_end: new Date(Date.now() + 60 * 60_000).toISOString(),
      org_id: "oro",
      code_sha: codeSha,
      plan_sha256: "8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a",
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      target: {
        project: "isolated-local",
        branch: "isolated-local",
        endpoint: parsed.hostname,
        database: parsed.pathname.replace(/^\//, ""),
        role: decodeURIComponent(parsed.username),
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "apply-069-"));
    const approvalFile = join(dir, "approval.json");
    const approvalRaw = JSON.stringify(approval);
    writeFileSync(approvalFile, approvalRaw);
    const approvalSha = createHash("sha256").update(approvalRaw).digest("hex");
    const applyEnv = {
      ...process.env,
      STAGE2CD_RECOVERY_DATABASE_URL: db.url,
      STAGE2CD_DEPLOYMENT_ANCHOR: ANCHOR,
    };
    const missingApproval = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--import",
      "./test/register.mjs",
      "scripts/stage2cd-apply-069.mts",
      "--run",
      "--authorize-stage2cd-apply-069",
      "--isolated-test-mode",
    ], { encoding: "utf8", env: applyEnv });
    assert.equal(missingApproval.status, 2);
    assert.match(missingApproval.stderr, /approval_file_required/);
    assert.equal(missingApproval.stderr.includes("postgres://"), false);

    const holder = new pg.Client({ connectionString: db.url });
    await holder.connect();
    await holder.query("BEGIN");
    await holder.query(`LOCK TABLE platform.invoice_send_family_barrier IN ACCESS EXCLUSIVE MODE`);
    const blocked = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--import",
      "./test/register.mjs",
      "scripts/stage2cd-apply-069.mts",
      "--run",
      "--authorize-stage2cd-apply-069",
      "--isolated-test-mode",
      "--approval-file",
      approvalFile,
      "--expected-approval-sha256",
      approvalSha,
      "--code-sha",
      codeSha,
    ], {
      encoding: "utf8",
      env: applyEnv,
      timeout: 20_000,
    });
    assert.equal(blocked.status, 2);
    assert.match(`${blocked.stderr}${blocked.stdout}`, /lock_timeout|lock timeout|canceling statement due to lock timeout/i);
    assert.equal(`${blocked.stderr}${blocked.stdout}`.includes(parsed.password), false);
    const absent = await db.query<{ present: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
    );
    assert.equal(absent[0]?.present, false);
    await holder.query("ROLLBACK");
    await holder.end();

    const applied = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--import",
      "./test/register.mjs",
      "scripts/stage2cd-apply-069.mts",
      "--run",
      "--authorize-stage2cd-apply-069",
      "--isolated-test-mode",
      "--approval-file",
      approvalFile,
      "--expected-approval-sha256",
      approvalSha,
      "--code-sha",
      codeSha,
    ], {
      encoding: "utf8",
      env: applyEnv,
    });
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    const ledger = await db.query<{ checksum: string }>(
      `SELECT checksum FROM platform.schema_migrations WHERE migration_id = '069_phase9b2_stage2cd_session_recovery.sql'`,
    );
    assert.equal(ledger[0]?.checksum, "8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a");
    const canceled = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_constraint
        WHERE conname = 'invoice_send_family_barrier_state_check'
          AND pg_get_constraintdef(oid) LIKE '%canceled%'`,
    );
    assert.equal(canceled[0]?.n, "1");
  } finally {
    await db.close();
  }
});

test("aborted new-session queued row needs a new approval and cannot reuse the seed hash", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedLegacy(db);
    const fields = admission("abort-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "abort-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("abort-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    armDeploymentEvidence();
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "abort-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(CODE_SHA),
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      approvalSha256: admission("abort-bind").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
    const fixture = (await buildStage2cdSessionFixtures("abort-run")).find((item) => item.business === "emoro")!;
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
    const closed = await finalizeControlledSession({
      query: db.query,
      sessionId: seeded.sessionId,
      status: "revoked",
      reason: "test_abort",
    });
    assert.equal(closed.ok, true);
    const reused = await voidAbortedSessionQueuedOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      sessionId: seeded.sessionId,
      actor: "pat.z@orosvc.com",
      authorized: true,
      invoiceNumber: fixture.invoiceNumber,
      jobId: fixture.jobId,
      business: "emoro",
      ...fields,
    });
    assert.equal(reused.ok, false);
    assert.equal(reused.reason, "authorization_reuse_rejected");
    const fresh = admission("abort-void-new");
    const voided = await voidAbortedSessionQueuedOutbox({
      query: db.query,
      outboxId: queued.row!.id,
      sessionId: seeded.sessionId,
      actor: "pat.z@orosvc.com",
      authorized: true,
      invoiceNumber: fixture.invoiceNumber,
      jobId: fixture.jobId,
      business: "emoro",
      ...fresh,
    });
    assert.equal(voided.ok, true, voided.reason);
    const row = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE id = $1::uuid`, [queued.row!.id]);
    assert.equal(row[0]?.status, "canceled");
    const next = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "abort-run-2",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("abort-run-2")),
      ...admission("abort-run-2"),
    });
    assert.equal(next.ok, true, next.reason);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("authorize-send CLI stays default-OFF and rejects unapproved production mode", () => {
  const off = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-authorize-send.mts",
  ], { encoding: "utf8" });
  assert.equal(off.status, 0);
  assert.match(off.stdout, /default_off/);
  const denied = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-authorize-send.mts",
    "--run",
    "--authorize-stage2cd-controlled-send",
    "--production-mode",
  ], { encoding: "utf8", env: { ...process.env, STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED: "true", STAGE2CD_PRODUCTION_ADMISSION_ENABLED: "" } });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /production_mode_unapproved/);
});

test("seed and void CLIs stay default-OFF and reject unapproved production mode", () => {
  for (const script of [
    "scripts/stage2cd-session-seed.mts",
    "scripts/stage2cd-legacy-queued-void.mts",
    "scripts/stage2cd-aborted-session-queued-void.mts",
    "scripts/stage2cd-apply-069.mts",
  ]) {
    const skipped = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--import",
      "./test/register.mjs",
      script,
    ], { encoding: "utf8" });
    assert.equal(skipped.status, 0, script);
    assert.match(skipped.stdout, /default_off/);
  }
  const denied = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-session-seed.mts",
    "--run",
    "--authorize-stage2cd-session-seed",
    "--production-mode",
  ], { encoding: "utf8", env: { ...process.env, STAGE2CD_PRODUCTION_ADMISSION_ENABLED: "" } });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /production_mode_unapproved/);
});

test("runner SIGINT cancels the in-flight request and then close-only", async () => {
  let aborted = false;
  let closeOnly = false;
  let sawRequest = false;
  const server = createServer((req, res) => {
    sawRequest = true;
    if ((req.url ?? "").includes("backupCloseOnly=true")) {
      closeOnly = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        locked: 2,
        fatalLockbackFailed: false,
        sessionTerminal: true,
        gates: [
          { business: "emoro", sendEnabled: false, revoked: true },
          { business: "emporo", sendEnabled: false, revoked: true },
        ],
      }));
      return;
    }
    req.on("close", () => { aborted = true; });
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, dbNow: new Date().toISOString() }));
      }
    }, 15_000);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const child = spawn(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-deterministic-runner.mts",
    "--run",
    "--authorize-stage2cd-deterministic-runner",
    "--session-id",
    "11111111-1111-4111-8111-111111111111",
    "--run-id",
    "signal-run",
  ], {
    env: {
      ...process.env,
      STAGE2CD_BASE_URL: `http://127.0.0.1:${port}`,
      STAGE2CD_OWNER_SESSION_COOKIE: "owner-cookie-value",
      STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
    },
  });
  const started = Date.now();
  while (!sawRequest && Date.now() - started < 8_000) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(sawRequest, true);
  child.kill("SIGINT");
  const exit = await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(aborted, true);
  assert.equal(closeOnly, true);
  assert.equal(exit === 1 || exit === 2, true);
});

test("runner SIGTERM cancels the in-flight request and then close-only", async () => {
  let closeOnly = false;
  let sawRequest = false;
  const server = createServer((req, res) => {
    sawRequest = true;
    if ((req.url ?? "").includes("backupCloseOnly=true")) {
      closeOnly = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        locked: 2,
        fatalLockbackFailed: false,
        sessionTerminal: true,
        gates: [
          { business: "emoro", sendEnabled: false, revoked: true },
          { business: "emporo", sendEnabled: false, revoked: true },
        ],
      }));
      return;
    }
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, dbNow: new Date().toISOString() }));
      }
    }, 15_000);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const child = spawn(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-deterministic-runner.mts",
    "--run",
    "--authorize-stage2cd-deterministic-runner",
    "--session-id",
    "11111111-1111-4111-8111-111111111111",
    "--run-id",
    "signal-run",
  ], {
    env: {
      ...process.env,
      STAGE2CD_BASE_URL: `http://127.0.0.1:${port}`,
      STAGE2CD_OWNER_SESSION_COOKIE: "owner-cookie-value",
      STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
    },
  });
  const started = Date.now();
  while (!sawRequest && Date.now() - started < 8_000) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(sawRequest, true);
  child.kill("SIGTERM");
  const exit = await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(closeOnly, true);
  assert.equal(exit === 1 || exit === 2, true);
});

test("deployment bind rejects the previous READY id and gate open requires the new bound id", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const fields = admission("bind-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "bind-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("bind-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const unbound = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(unbound.ok, false);
    if (!unbound.ok) assert.equal(unbound.reason, "deployment_unbound");
    armDeploymentEvidence("dpl_test_oldready", "dpl_test_oldready");
    const stale = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "bind-run",
      deploymentId: "dpl_test_oldready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(CODE_SHA, "dpl_test_oldready", "dpl_test_oldready"),
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      approvalSha256: admission("bind-stale").approvalSha256,
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "stale_deployment_id_rejected");
    armDeploymentEvidence();
    const bound = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "bind-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(CODE_SHA),
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      approvalSha256: admission("bind-ok").approvalSha256,
    });
    assert.equal(bound.ok, true, bound.ok ? "" : bound.reason);
    process.env.STAGE2CD_DEPLOYMENT_ID = "dpl_test_oldready";
    const mismatched = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(mismatched.ok, false);
    if (!mismatched.ok) assert.equal(mismatched.reason, "deployment_id_mismatch");
  } finally {
    await db.close();
  }
});

test("070 CLI apply succeeds and rolls back a partial schema", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    for (const migrationId of PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069) {
      if (migrationId !== "056_email_outbox_invoice_lifecycle.sql"
        && migrationId !== "063_schema_migration_ledger.sql"
        && migrationId !== "064_invoice_lifecycle_backfill_audit.sql"
        && migrationId !== "065_invoice_lifecycle_backfill.sql"
        && migrationId !== "066_invoice_lifecycle_atomic_write.sql"
        && migrationId !== "067_a9b2_gmail_anti_duplication.sql") {
        await db.query(migrationSql(migrationId));
      }
      await db.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ($1, $2, 'isolated-test', 'pre-069')
         ON CONFLICT (migration_id) DO NOTHING`,
        [migrationId, computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url)))],
      );
    }
    await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
    await db.query(
      `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
       VALUES ('069_phase9b2_stage2cd_session_recovery.sql', $1, 'isolated-test', '069')`,
      ["8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a"],
    );
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_by)
       VALUES ('oro','emoro',false,true,'test'), ('oro','emporo',false,true,'test')
       ON CONFLICT (org_id, business) DO UPDATE SET send_enabled = false, revoked = true`,
    );
    const codeSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const parsed = new URL(db.url);
    const checksum = computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url)));
    const approval = {
      kind: "stage2cd-apply-070-approval",
      window_start: new Date(Date.now() - 60_000).toISOString(),
      window_end: new Date(Date.now() + 60 * 60_000).toISOString(),
      org_id: "oro",
      code_sha: codeSha,
      plan_sha256: checksum,
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      target: {
        project: "isolated-local",
        branch: "isolated-local",
        endpoint: parsed.hostname,
        database: parsed.pathname.replace(/^\//, ""),
        role: decodeURIComponent(parsed.username),
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "apply-070-"));
    const approvalFile = join(dir, "approval.json");
    const approvalRaw = JSON.stringify(approval);
    writeFileSync(approvalFile, approvalRaw);
    const approvalSha = createHash("sha256").update(approvalRaw).digest("hex");
    const applyEnv = { ...process.env, STAGE2CD_RECOVERY_DATABASE_URL: db.url, STAGE2CD_DEPLOYMENT_ANCHOR: ANCHOR };
    const wrongTarget = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", "--import", "./test/register.mjs",
      "scripts/stage2cd-apply-070.mts", "--run", "--authorize-stage2cd-apply-070", "--isolated-test-mode",
      "--approval-file", approvalFile, "--expected-approval-sha256", approvalSha, "--code-sha", codeSha,
    ], { encoding: "utf8", env: { ...applyEnv, STAGE2CD_RECOVERY_DATABASE_URL: "postgres://oro_test:oro_test@example.invalid:5432/neondb" } });
    assert.equal(wrongTarget.status, 2);
    assert.match(wrongTarget.stderr, /local_postgres_required|forbidden/);
    assert.equal(wrongTarget.stderr.includes("oro_test:oro_test"), false);

    await db.query(`CREATE TABLE platform.invoice_gmail_admission_receipt (approval_sha256 text PRIMARY KEY)`);
    assert.equal(await detectAdmissionSchemaStatus(db.query), "partial");
    const partial = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", "--import", "./test/register.mjs",
      "scripts/stage2cd-apply-070.mts", "--run", "--authorize-stage2cd-apply-070", "--isolated-test-mode",
      "--approval-file", approvalFile, "--expected-approval-sha256", approvalSha, "--code-sha", codeSha,
    ], { encoding: "utf8", env: applyEnv });
    assert.equal(partial.status, 2);
    assert.match(partial.stderr, /schema_070_already_present|schema_070_partial|schema_070_ledger_mismatch/);
    await db.query(`DROP TABLE platform.invoice_gmail_admission_receipt`);

    const applied = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", "--import", "./test/register.mjs",
      "scripts/stage2cd-apply-070.mts", "--run", "--authorize-stage2cd-apply-070", "--isolated-test-mode",
      "--approval-file", approvalFile, "--expected-approval-sha256", approvalSha, "--code-sha", codeSha,
    ], { encoding: "utf8", env: applyEnv });
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    assert.equal(await detectAdmissionSchemaStatus(db.query), "ready");
    const ledger = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.schema_migrations`);
    assert.equal(ledger[0]?.n, "9");
  } finally {
    await db.close();
  }
});

test("deployment bind is atomic and send requires independent D3 authorization", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const fields = admission("d3-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "d3-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("d3-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    armDeploymentEvidence();
    const closed = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "wrong-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      controlPlane: readyControlPlane(CODE_SHA),
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      approvalSha256: admission("d3-wrong-run").approvalSha256,
    });
    assert.equal(closed.ok, false);
    if (!closed.ok) assert.equal(closed.reason, "run_id_mismatch");
    const bindEnv = { ...process.env };
    const [first, second] = await Promise.all([
      bindSessionDeployment({
        query: db.query,
        sessionId: seeded.sessionId,
        runId: "d3-run",
        deploymentId: "dpl_test_ready",
        previousDeploymentId: "dpl_test_oldready",
        actor: "pat.z@orosvc.com",
        env: bindEnv,
        controlPlane: readyControlPlane(CODE_SHA),
        windowStart: fields.windowStart,
        windowEnd: fields.windowEnd,
        codeSha: fields.codeSha,
        deploymentAnchor: fields.deploymentAnchor,
        approvalSha256: admission("d3-bind-a").approvalSha256,
      }),
      bindSessionDeployment({
        query: db.query,
        sessionId: seeded.sessionId,
        runId: "d3-run",
        deploymentId: "dpl_test_ready",
        previousDeploymentId: "dpl_test_oldready",
        actor: "pat.z@orosvc.com",
        env: bindEnv,
        controlPlane: readyControlPlane(CODE_SHA),
        windowStart: fields.windowStart,
        windowEnd: fields.windowEnd,
        codeSha: fields.codeSha,
        deploymentAnchor: fields.deploymentAnchor,
        approvalSha256: admission("d3-bind-b").approvalSha256,
      }),
    ]);
    const wins = [first, second].filter((item) => item.ok);
    assert.equal(wins.length, 1);
    const bindings = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.invoice_gmail_deployment_binding WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(bindings[0]?.n, "1");
    const boundId = (await db.query<{ deployment_id: string }>(
      `SELECT deployment_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    ))[0]?.deployment_id;
    armDeploymentEvidence(boundId || "dpl_test_ready");
    const fixture = (await buildStage2cdSessionFixtures("d3-run")).find((item) => item.business === "emoro")!;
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
    let providerCalls = 0;
    const { dispatchProductionGmailSend } = await import("@/lib/platform/gmail-production/production-send");
    const denied = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-4000-8000-000000000000",
      actorEmail: "pat.z@orosvc.com",
      env: { ...ENABLED, STAGE2CD_DEPLOYMENT_ID: boundId },
      transport: {
        async send(_message, ctx) {
          providerCalls += 1;
          const gate = await ctx.beforePost();
          if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
          return { ok: true as const, providerMessageId: "should-not-send", threadId: "t", httpStatus: 200 };
        },
      },
    });
    assert.equal(denied.ok, false);
    assert.equal(providerCalls, 0);
    const sendBytes = d3Manifest({
      sessionId: seeded.sessionId,
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: CODE_SHA,
      deploymentAnchor: ANCHOR,
      deploymentId: boundId || "dpl_test_ready",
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
    await db.query(
      `UPDATE platform.invoice_gmail_controlled_session SET window_end = clock_timestamp() - interval '1 minute' WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    const expired = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emporo",
      sendEnabled: true,
      revoked: false,
      updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60_000),
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.reason, "approval_window_closed");
    const closedGate = await writeSessionSendGate({
      query: db.query,
      sessionId: seeded.sessionId,
      business: "emoro",
      sendEnabled: false,
      revoked: true,
      updatedBy: "pat.z@orosvc.com",
    });
    assert.equal(closedGate.ok, true, closedGate.ok ? "" : closedGate.reason);
    void fixture;
  } finally {
    await db.close();
  }
});

test("production apply stays hard-disabled and raw 069 SQL cannot apply", async () => {
  const denied = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", "--import", "./test/register.mjs",
    "scripts/stage2cd-apply-070.mts", "--run", "--authorize-stage2cd-apply-070", "--production-mode",
  ], { encoding: "utf8", env: { ...process.env, STAGE2CD_PRODUCTION_ADMISSION_ENABLED: "true" } });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /production_apply_disabled/);
  const db = await openIsolatedPg();
  try {
    await assert.rejects(() => db.query(readFileSync(new URL("../docs/stage2-offline-pack/069_production_apply.sql", import.meta.url), "utf8")));
    const present = await db.query<{ present: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
    );
    assert.equal(present[0]?.present, false);
  } finally {
    await db.close();
  }
});

test("070 CLI rejects a wrong existing ledger checksum and leaves schema absent", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    for (const migrationId of PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069) {
      if (migrationId !== "056_email_outbox_invoice_lifecycle.sql"
        && migrationId !== "063_schema_migration_ledger.sql"
        && migrationId !== "064_invoice_lifecycle_backfill_audit.sql"
        && migrationId !== "065_invoice_lifecycle_backfill.sql"
        && migrationId !== "066_invoice_lifecycle_atomic_write.sql"
        && migrationId !== "067_a9b2_gmail_anti_duplication.sql") {
        await db.query(migrationSql(migrationId));
      }
      await db.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ($1, $2, 'isolated-test', 'pre-069')
         ON CONFLICT (migration_id) DO NOTHING`,
        [migrationId, computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url)))],
      );
    }
    await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
    await db.query(
      `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
       VALUES ('069_phase9b2_stage2cd_session_recovery.sql', $1, 'isolated-test', '069')`,
      ["0".repeat(64)],
    );
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_by)
       VALUES ('oro','emoro',false,true,'test'), ('oro','emporo',false,true,'test')`,
    );
    const codeSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const parsed = new URL(db.url);
    const checksum = computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url)));
    const approvalRaw = JSON.stringify({
      kind: "stage2cd-apply-070-approval",
      window_start: new Date(Date.now() - 60_000).toISOString(),
      window_end: new Date(Date.now() + 60 * 60_000).toISOString(),
      org_id: "oro",
      code_sha: codeSha,
      plan_sha256: checksum,
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      target: {
        project: "isolated-local",
        branch: "isolated-local",
        endpoint: parsed.hostname,
        database: parsed.pathname.replace(/^\//, ""),
        role: decodeURIComponent(parsed.username),
      },
    });
    const dir = mkdtempSync(join(tmpdir(), "apply-070-bad-"));
    const approvalFile = join(dir, "approval.json");
    writeFileSync(approvalFile, approvalRaw);
    const denied = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", "--import", "./test/register.mjs",
      "scripts/stage2cd-apply-070.mts", "--run", "--authorize-stage2cd-apply-070", "--isolated-test-mode",
      "--approval-file", approvalFile,
      "--expected-approval-sha256", createHash("sha256").update(approvalRaw).digest("hex"),
      "--code-sha", codeSha,
    ], { encoding: "utf8", env: { ...process.env, STAGE2CD_RECOVERY_DATABASE_URL: db.url, STAGE2CD_DEPLOYMENT_ANCHOR: ANCHOR } });
    assert.equal(denied.status, 2);
    assert.match(denied.stderr, /migration_checksum_mismatch/);
    assert.equal(await detectAdmissionSchemaStatus(db.query), "absent");
  } finally {
    await db.close();
  }
});

test("bind failure after writes rolls back receipt, session, and binding", async () => {
  const db = await openPg();
  try {
    await seedLegacy(db);
    const fields = admission("rollback-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "rollback-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("rollback-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const bindHash = admission("rollback-bind").approvalSha256;
    const failed = await bindSessionDeployment({
      query: db.query,
      sessionId: seeded.sessionId,
      runId: "rollback-run",
      deploymentId: "dpl_test_ready",
      previousDeploymentId: "dpl_test_oldready",
      actor: "pat.z@orosvc.com",
      approvalSha256: bindHash,
      windowStart: fields.windowStart,
      windowEnd: fields.windowEnd,
      codeSha: fields.codeSha,
      deploymentAnchor: fields.deploymentAnchor,
      controlPlane: readyControlPlane(CODE_SHA),
      testFailAfterWrite: true,
    });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.reason, "injected_bind_failure");
    const session = await db.query<{ deployment_id: string }>(
      `SELECT deployment_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(session[0]?.deployment_id, "");
    const receipts = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.invoice_gmail_admission_receipt WHERE approval_sha256 = $1`,
      [bindHash],
    );
    assert.equal(receipts[0]?.n, "0");
    const bindings = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.invoice_gmail_deployment_binding WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(bindings[0]?.n, "0");
  } finally {
    await db.close();
  }
});

test("Vercel deployment parser reads projectId, ownerId, and meta.githubCommitSha", () => {
  const parsed = parseVercelDeploymentResponse({
    id: "dpl_9f3K2mQ8vL1nR4tY",
    readyState: "READY",
    projectId: "prj_2j3xNSrNK9Mn8zMAeLfrBV7otVHy",
    ownerId: "team_K0UAP7cqzW0oMKFbvmWH97JI",
    target: "production",
    meta: { githubCommitSha: "ab".repeat(20) },
    creator: { uid: "ignored" },
  });
  assert.equal(parsed.projectId, "prj_2j3xNSrNK9Mn8zMAeLfrBV7otVHy");
  assert.equal(parsed.teamId, "team_K0UAP7cqzW0oMKFbvmWH97JI");
  assert.equal(parsed.sha, "ab".repeat(20));
  assert.equal(parsed.readyState, "READY");
});

test("production runtime identity ignores operator overrides and rejects mismatches", () => {
  const env = {
    VERCEL_ENV: "production",
    VERCEL_DEPLOYMENT_ID: "dpl_platformready",
    VERCEL_GIT_COMMIT_SHA: "cd".repeat(20),
    STAGE2CD_DEPLOYMENT_ID: "dpl_operator",
    STAGE2CD_CODE_SHA: "ef".repeat(20),
  };
  assert.equal(readRuntimeDeploymentId(env), "dpl_platformready");
  assert.equal(readRuntimeCodeSha(env), "cd".repeat(20));
  assert.equal(runtimeIdentityMismatch(env), "deployment_id_mismatch");
});

test("HTTP void in production rejects empty live database metadata", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedLegacy(db);
    const manifest = {
      kind: "stage2cd-legacy-queued-void-approval",
      window_start: new Date(Date.now() - 60_000).toISOString(),
      window_end: new Date(Date.now() + 60 * 60_000).toISOString(),
      org_id: "oro",
      code_sha: CODE_SHA,
      plan_sha256: createHash("sha256").update(`${LEGACY_ABORTED_S901_OUTBOX_ID}|TEST_INV_S901|stage2c-synthetic-emoro|emoro|oro`).digest("hex"),
      deployment_anchor: ANCHOR,
      recipient: "zhuyubskl@gmail.com",
      outbox_id: LEGACY_ABORTED_S901_OUTBOX_ID,
      invoice_number: "TEST_INV_S901",
      job_id: "stage2c-synthetic-emoro",
      business: "emoro",
      target: {
        project: "holy-heart-67062063",
        branch: "br-soft-paper-a7pdzxfd",
        endpoint: "ep-floral-hill-a7fyjkwf",
        database: "neondb",
        role: "neondb_owner",
      },
    };
    const raw = JSON.stringify(manifest);
    const denied = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: { ...ENABLED, VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: CODE_SHA, VERCEL_DEPLOYMENT_ID: "dpl_test_ready", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready", STAGE2CD_CODE_SHA: CODE_SHA, STAGE2CD_APPROVED_SHA256S: createHash("sha256").update(raw).digest("hex") },
      body: {
        mode: "void_legacy_queued",
        jobId: "stage2c-synthetic-emoro",
        invoiceNumber: "TEST_INV_S901",
        outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
        authorized: true,
        approvalManifest: raw,
        approvalSha256: createHash("sha256").update(raw).digest("hex"),
      },
    });
    assert.equal(denied.status, 409);
    const body = await denied.json() as { reason?: string };
    assert.equal(body.reason, "missing_endpoint_id", body.reason);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("backup close-only reads only the current session outboxes and still closes if the read fails", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    await seedLegacy(db);
    const fields = admission("close-run");
    const seeded = await runControlledSessionSeed({
      query: db.query,
      authorized: true,
      runId: "close-run",
      actor: "pat.z@orosvc.com",
      expectedPlanSha256: planSha256ForSessionFixtures(await buildStage2cdSessionFixtures("close-run")),
      ...fields,
    });
    assert.equal(seeded.ok, true, seeded.reason);
    const { finalizeControlledSession } = await import("@/lib/platform/gmail-production/session-gate");
    const finalized = await finalizeControlledSession({ query: db.query, sessionId: seeded.sessionId, status: "closed", reason: "test_close" });
    assert.equal(finalized.ok, true, finalized.ok ? "" : finalized.reason);
    await db.query(
      `INSERT INTO platform.email_outbox (org_id, business, job_id, channel, idempotency_key, payload, status, scheduled_send_at)
       VALUES ('oro','emoro','lookalike','email','lookalike-key', '{"productionGmail":true,"invoiceNumber":"TEST_INV_R9991"}'::jsonb, 'unknown', clock_timestamp())`,
    );
    const closed = await handleInvoiceGmailWatchdogRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      backupCloseOnly: true,
      sessionId: seeded.sessionId,
    });
    assert.equal(closed.status, 200, JSON.stringify(await closed.clone().json()));
    const body = await closed.json() as { ok?: boolean; outboxes?: unknown[] };
    assert.equal(body.ok, true);
    assert.equal(Array.isArray(body.outboxes), true);
    const gates = await db.query<{ revoked: boolean }>(`SELECT revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`, [seeded.sessionId]);
    assert.equal(gates.every((row) => row.revoked === true), true);

    const { attachQueryTransaction, queryTransactionRunner } = await import("@/lib/platform/invoices/query-transaction");
    const runner = queryTransactionRunner(db.query);
    const failingQuery = attachQueryTransaction(async (sql: string, params?: unknown[]) => {
      if (sql.includes("invoice_gmail_session_fixture")) throw new Error("read_failed");
      return db.query(sql, params);
    }, runner!);
    const failedRead = await handleInvoiceGmailWatchdogRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: failingQuery,
      backupCloseOnly: true,
      sessionId: seeded.sessionId,
    });
    assert.equal(failedRead.status, 409);
    const failedBody = await failedRead.json() as { reason?: string; alertRequired?: boolean };
    assert.equal(failedBody.reason, "terminal_read_failed");
    assert.equal(failedBody.alertRequired, true);
    const stillClosed = await db.query<{ revoked: boolean; send_enabled: boolean }>(
      `SELECT revoked, send_enabled FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`,
      [seeded.sessionId],
    );
    assert.equal(stillClosed.every((row) => row.revoked === true && row.send_enabled === false), true);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("deterministic runner CLI succeeds when backup close-only returns real outboxes", async () => {
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const runId = "cli-success-run";
  const emoro = runScopedSessionFixtureIdentity(runId, "emoro");
  const emporo = runScopedSessionFixtureIdentity(runId, "emporo");
  const plans = [emoro, emporo];
  let closeCalls = 0;
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : {};
      const plan = plans.find((item) => item.invoiceNumber === body.invoiceNumber) ?? emoro;
      const now = new Date().toISOString();
      const send = (status: number, payload: Record<string, unknown>) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (url.includes("backupCloseOnly=true")) {
        closeCalls += 1;
        send(200, {
          ok: true,
          locked: 2,
          fatalLockbackFailed: false,
          sessionTerminal: true,
          gates: [
            { business: "emporo", sendEnabled: false, revoked: true },
            { business: "emoro", sendEnabled: false, revoked: true },
          ],
          outboxes: [
            { business: "emporo", status: "sent", providerMessageId: "gmail-emporo" },
            { business: "emoro", status: "sent", providerMessageId: "gmail-emoro" },
          ],
        });
        return;
      }
      if (body.mode === "session_plan") {
        send(200, {
          ok: true,
          sendMode: "dual_brand",
          brands: plans.map((item) => ({ business: item.business, jobId: item.jobId, invoiceNumber: item.invoiceNumber, orgId: "oro", sessionId })),
        });
        return;
      }
      if (url.includes("/watchdog")) {
        send(200, {
          ok: true,
          alertRequired: false,
          backupCloseOnlyRequired: false,
          fatalLockbackFailed: false,
          dbNow: now,
          deploymentId: "dpl_test_ready",
          runtimeDeploymentId: "dpl_test_ready",
        });
        return;
      }
      const identity = { orgId: "oro", business: plan.business, jobId: plan.jobId, invoiceNumber: plan.invoiceNumber, sessionId };
      if (body.mode === "gate" && body.sendEnabled === true) {
        send(200, { ok: true, sessionDeadline: new Date(Date.now() + 14 * 60_000).toISOString(), ...identity });
        return;
      }
      if (body.mode === "approve") {
        send(200, { ok: true, approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(), ...identity });
        return;
      }
      if (body.mode === "enqueue") {
        send(200, {
          ok: true,
          ...identity,
          outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          dbNow: now,
          row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", scheduledSendAt: new Date(Date.now() - 1000).toISOString(), business: plan.business, jobId: plan.jobId, orgId: "oro", payload: { approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", invoiceNumber: plan.invoiceNumber } },
        });
        return;
      }
      if (body.mode === "send") {
        send(200, { ok: true, deliveryState: "sent_confirmed", status: "sent", providerMessageId: plan.business === "emoro" ? "gmail-emoro" : "gmail-emporo", outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ...identity });
        return;
      }
      if (body.mode === "gate" && body.enabled === false) {
        send(200, { ok: true, closeOnly: true });
        return;
      }
      if (body.mode === "session_close") {
        send(200, { ok: true, status: "closed", sessionId });
        return;
      }
      send(500, { ok: false, reason: "unexpected" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const child = spawn(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-deterministic-runner.mts",
    "--run",
    "--authorize-stage2cd-deterministic-runner",
    "--session-id",
    sessionId,
    "--run-id",
    runId,
  ], {
    env: {
      ...process.env,
      STAGE2CD_BASE_URL: `http://127.0.0.1:${port}`,
      STAGE2CD_OWNER_SESSION_COOKIE: "owner-cookie-value",
      STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const status = await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(status, 0, `${stderr}\n${stdout}`);
  assert.match(stdout, /"ok": true/);
  assert.equal(closeCalls, 1);
});

test("void library refuses a 070 schema without admission fields", async () => {
  const db = await openPg();
  try {
    const denied = await voidNeverAcceptedQueuedOutbox({
      query: db.query,
      outboxId: LEGACY_ABORTED_S901_OUTBOX_ID,
      actor: "pat.z@orosvc.com",
      authorized: true,
    });
    assert.equal(denied.reason, "approval_manifest_required");
  } finally {
    await db.close();
  }
});
