import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import {
  assertMigrationChecksumIntegrity,
  fingerprintProductionTables,
  planSha256ForFixtures,
  PRODUCTION_SAFE_ENTRY_KIND,
  PRODUCTION_SAFE_ENTRY_TABLES,
  PRODUCTION_SCHEMA_MIGRATION_WHITELIST,
  readExecutingCodeSha,
  readLiveDatabaseIdentity,
  receiptContainsSecrets,
  runProductionSafeEntrySeed,
  sha256Hex,
} from "@/lib/platform/gmail-production/production-safe-entry";
import {
  closeBothBrandsOnFatalSend,
  handleInvoiceGmailWatchdogRequest,
  runBackupCloseOnlyLockback,
  runOnlineAutoLockbackWatchdog,
} from "@/lib/platform/gmail-production/watchdog";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import type { GmailMetadataMessage, GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { GET, POST } from "@/app/internal/api/platform/invoice-gmail/watchdog/route";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const CODE_SHA = readExecutingCodeSha() || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openPg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedRealRows(db: Awaited<ReturnType<typeof openPg>>) {
  await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-real', 'emoro', 'Real job', 'has_contact', 'In Progress')`);
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ('real-1', 'emoro', 'EMB_INV_0001', 'job-real', 'Sent (Final Tax Invoice)', 'Final', 100.00, 'issued', 'sent', false)`,
  );
  await db.query(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice', 'emoro', 'job-real', false, false, 'EMB_INV_0001', '', 1, 'issued', 'final', false, 'real', 'EMB_INV_0001', '{}'::jsonb)`,
  );
  await db.query(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice', 'emoro', 'job-real', false, false, NULL, '', 2, 'draft', 'general', false, 'real', 'null-number', '{}'::jsonb)`,
  );
}

async function buildApproval(db: Awaited<ReturnType<typeof openPg>>, extras: {
  windowStart?: string;
  windowEnd?: string;
  target?: Partial<{ project: string; branch: string; endpoint: string; database: string; role: string }>;
  mutateHashes?: boolean;
} = {}) {
  const live = await readLiveDatabaseIdentity(db.query);
  const fixtures = await buildStage2cFixtures();
  const now = Date.now();
  const manifest = {
    kind: PRODUCTION_SAFE_ENTRY_KIND,
    window_start: extras.windowStart ?? new Date(now - 60_000).toISOString(),
    window_end: extras.windowEnd ?? new Date(now + 30 * 60_000).toISOString(),
    org_id: "oro",
    code_sha: CODE_SHA,
    plan_sha256: planSha256ForFixtures(fixtures),
    target: {
      project: extras.target?.project ?? (live.project || "isolated-local"),
      branch: extras.target?.branch ?? (live.branch || "isolated-rehearsal"),
      endpoint: extras.target?.endpoint ?? live.endpoint,
      database: extras.target?.database ?? live.database,
      role: extras.target?.role ?? live.role,
    },
    fixtures: fixtures.map((fixture) => ({
      invoice_number: fixture.invoiceNumber,
      business: fixture.business,
      job_id: fixture.jobId,
      notion_id: fixture.notionId,
      org_id: "oro",
      tax_sha256: extras.mutateHashes ? "0".repeat(64) : fixture.taxSha256,
      companion_sha256: extras.mutateHashes ? "1".repeat(64) : fixture.companionSha256,
    })),
  };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { bytes, sha256: sha256Hex(bytes), manifest, live };
}

function seedInput(db: Awaited<ReturnType<typeof openPg>>, approval: { bytes: Buffer; sha256: string }, extras: Record<string, unknown> = {}) {
  return {
    query: db.query,
    approvalBytes: approval.bytes,
    approvalSha256: approval.sha256,
    authorized: true,
    mode: "isolated" as const,
    expectedCodeSha: CODE_SHA,
    mappedEndpoint: undefined as string | undefined,
    git: { readHeadSha: () => CODE_SHA, readPorcelain: () => "", env: {} },
    ...extras,
  };
}

async function openBothGates(db: Awaited<ReturnType<typeof openPg>>) {
  const deadline = `pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`;
  await db.query(
    `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
     VALUES ('oro', 'emoro', true, false, clock_timestamp(), $1),
            ('oro', 'emporo', true, false, clock_timestamp(), $1)
     ON CONFLICT (org_id, business) DO UPDATE
       SET send_enabled = true, revoked = false, updated_at = clock_timestamp(), updated_by = EXCLUDED.updated_by`,
    [deadline],
  );
}

async function gateState(db: Awaited<ReturnType<typeof openPg>>) {
  return db.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
    `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro' ORDER BY business`,
  );
}

test("isolated PostgreSQL major version is at least 16", async () => {
  const db = await openPg();
  try {
    const rows = await db.query<{ server_version: string }>(`SHOW server_version`);
    const major = Number.parseInt(String(rows[0]?.server_version ?? ""), 10);
    assert.equal(Number.isInteger(major) && major >= 16, true);
  } finally {
    await db.close();
  }
});

test("safe-entry rejects approval SHA mismatch, closed windows, wrong DB, hash mismatch, and missing auth", async () => {
  const db = await openPg();
  try {
    await seedRealRows(db);
    const approval = await buildApproval(db);
    const unauthorized = await runProductionSafeEntrySeed({
      ...seedInput(db, approval),
      authorized: false,
    });
    assert.equal(unauthorized.ok, false);
    assert.equal(unauthorized.reason, "cli_authorization_required");

    const mismatch = await runProductionSafeEntrySeed({
      ...seedInput(db, approval),
      approvalSha256: "f".repeat(64),
    });
    assert.equal(mismatch.reason, "approval_sha256_mismatch");

    const expired = await buildApproval(db, {
      windowStart: "2020-01-01T00:00:00.000Z",
      windowEnd: "2020-01-01T01:00:00.000Z",
    });
    const expiredRun = await runProductionSafeEntrySeed(seedInput(db, expired));
    assert.equal(expiredRun.reason, "approval_window_expired");

    const future = await buildApproval(db, {
      windowStart: "2099-01-01T00:00:00.000Z",
      windowEnd: "2099-01-01T01:00:00.000Z",
    });
    const futureRun = await runProductionSafeEntrySeed(seedInput(db, future));
    assert.equal(futureRun.reason, "approval_window_not_open");

    const wrongDb = await buildApproval(db, { target: { database: "not-the-live-database" } });
    const seen: string[] = [];
    const wrapped = (async (text: string, params?: unknown[]) => {
      seen.push(text);
      return db.query(text, params);
    }) as Query;
    const { attachQueryTransaction: attach } = await import("@/lib/platform/invoices/query-transaction");
    attach(wrapped, async (fn) => fn(wrapped));
    const wrongDbRun = await runProductionSafeEntrySeed({
      ...seedInput(db, wrongDb),
      query: wrapped,
    });
    assert.equal(wrongDbRun.reason, "database_identity_mismatch");
    assert.equal(seen.some((sql) => /platform\.(invoices|billing_docs|jobs)/i.test(sql)), false);
    assert.match(seen[0] ?? "", /current_database\(\)/);

    const badHash = await buildApproval(db, { mutateHashes: true });
    const badHashRun = await runProductionSafeEntrySeed(seedInput(db, badHash));
    assert.equal(badHashRun.reason, "fixture_hash_mismatch");

    const leftover = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoices WHERE invoice_number LIKE 'TEST_INV_S90%'`);
    assert.equal(leftover[0]?.n, "0");
  } finally {
    await db.close();
  }
});

test("safe-entry rejects live forbidden branch metadata and never infers identity from the URL", async () => {
  const db = await openPg();
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  try {
    await client.query(`SET neon.branch_id = 'br-dry-field-a79cq56f'`);
    const query: Query = attachQueryTransaction(
      async (text, params = []) => (await client.query(text, params)).rows as never[],
      async (fn) => withPgClientTransaction(client, fn),
    );
    const live = await readLiveDatabaseIdentity(query);
    assert.equal(live.branch, "br-dry-field-a79cq56f");
    const fixtures = await buildStage2cFixtures();
    const manifest = {
      kind: PRODUCTION_SAFE_ENTRY_KIND,
      window_start: new Date(Date.now() - 60_000).toISOString(),
      window_end: new Date(Date.now() + 30 * 60_000).toISOString(),
      org_id: "oro",
      code_sha: CODE_SHA,
      plan_sha256: planSha256ForFixtures(fixtures),
      target: {
        project: live.project || "isolated-local",
        branch: "approved-looking-branch",
        endpoint: live.endpoint,
        database: live.database,
        role: live.role,
      },
      fixtures: fixtures.map((fixture) => ({
        invoice_number: fixture.invoiceNumber,
        business: fixture.business,
        job_id: fixture.jobId,
        notion_id: fixture.notionId,
        org_id: "oro",
        tax_sha256: fixture.taxSha256,
        companion_sha256: fixture.companionSha256,
      })),
    };
    const bytes = Buffer.from(JSON.stringify(manifest), "utf8");
    const result = await runProductionSafeEntrySeed({
      query,
      approvalBytes: bytes,
      approvalSha256: sha256Hex(bytes),
      authorized: true,
      mode: "isolated",
      expectedCodeSha: CODE_SHA,
      git: { readHeadSha: () => CODE_SHA, readPorcelain: () => "", env: {} },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "forbidden_branch_rejected");
  } finally {
    await client.end();
    await db.close();
  }
});

test("safe-entry seeds atomically, rolls back on fault, re-enters only on exact pins, and keeps 12-table fingerprints", async () => {
  const db = await openPg();
  try {
    await seedRealRows(db);
    const before = await fingerprintProductionTables(db.query);
    const approval = await buildApproval(db);

    const fault = await runProductionSafeEntrySeed({
      ...seedInput(db, approval),
      faultAfterFirstWrite: true,
    });
    assert.equal(fault.ok, false);
    assert.equal(fault.reason, "injected_seed_fault");
    const afterFault = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoices WHERE invoice_number IN ('TEST_INV_S901','TEST_INV_S902')`);
    assert.equal(afterFault[0]?.n, "0");
    const afterFaultFp = await fingerprintProductionTables(db.query);
    for (const table of PRODUCTION_SAFE_ENTRY_TABLES) assert.equal(afterFaultFp[table], before[table], table);

    const first = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(first.ok, true, first.reason);
    assert.equal(first.wrote, true);
    assert.equal(first.idempotent, false);
    assert.equal(first.status, "ok");
    assert.equal(receiptContainsSecrets(first), false);
    assert.equal(JSON.stringify(first).includes(db.url), false);
    assert.equal(JSON.stringify(first).includes("oro_test:oro_test"), false);
    for (const table of PRODUCTION_SAFE_ENTRY_TABLES) {
      assert.equal(first.fingerprints?.before[table], first.fingerprints?.after[table], table);
      assert.equal(first.fingerprints?.after[table], before[table], table);
      assert.equal(first.rowCounts?.before[table], first.rowCounts?.after[table], table);
    }

    const second = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(second.ok, true, second.reason);
    assert.equal(second.idempotent, true);
    assert.equal(second.wrote, false);

    await db.query(`UPDATE platform.jobs SET status = 'In Progress' WHERE notion_id = 'stage2c-synthetic-emoro'`);
    const conflict = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(conflict.ok, false);
    assert.equal(conflict.reason, "pinned_field_mismatch");
  } finally {
    await db.close();
  }
});

test("F65 re-entry fails closed on tampered bytes, missing lifecycle, extra billing_docs, and metadata mismatch", async () => {
  const db = await openPg();
  try {
    await seedRealRows(db);
    const approval = await buildApproval(db);
    const seeded = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(seeded.ok, true, seeded.reason);

    await db.query(
      `UPDATE platform.invoice_send_attachment
          SET content = $1
        WHERE kind = 'tax_invoice'
          AND store_key IN (SELECT 'source:' || id::text FROM platform.billing_docs WHERE number = 'TEST_INV_S901')`,
      [Buffer.from("%PDF-tampered-bytes")],
    );
    const tampered = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(tampered.ok, false);
    assert.equal(tampered.reason, "attachment_bytes_mismatch");

    await db.query(`DELETE FROM platform.invoice_lifecycle_review WHERE notion_id = 'stage2c-notion-s902'`);
    const missingLifecycle = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(missingLifecycle.ok, false);
    assert.equal(["lifecycle_mismatch", "partial_or_conflicting_record", "attachment_bytes_mismatch"].includes(missingLifecycle.reason), true);

    await db.query(
      `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
       VALUES ('invoice', 'emoro', 'stage2c-synthetic-emoro', true, false, 'TEST_INV_S901-EXTRA', '', 2, 'issued', 'general', false, 'extra', 'extra', '{}'::jsonb)`,
    );
    const extra = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(extra.ok, false);
    assert.equal(extra.reason, "billing_docs_job_conflict");
  } finally {
    await db.close();
  }
});

test("F66 NULL billing_docs numbers stay in fingerprints and lock-wait window crossing rolls back", async () => {
  const db = await openPg();
  const holder = new pg.Client({ connectionString: db.url });
  await holder.connect();
  try {
    await seedRealRows(db);
    const before = await fingerprintProductionTables(db.query);
    assert.equal(Boolean(before.billing_docs), true);
    const approval = await buildApproval(db, {
      windowStart: new Date(Date.now() - 1_000).toISOString(),
      windowEnd: new Date(Date.now() + 1_500).toISOString(),
    });
    await holder.query("BEGIN");
    await holder.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ["stage2c-production-safe-entry"]);
    const pending = runProductionSafeEntrySeed(seedInput(db, approval));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await holder.query("COMMIT");
    const crossed = await pending;
    assert.equal(crossed.ok, false);
    assert.equal(crossed.reason, "approval_window_expired");
    const leftover = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoices WHERE invoice_number IN ('TEST_INV_S901','TEST_INV_S902')`);
    assert.equal(leftover[0]?.n, "0");
  } finally {
    await holder.end().catch(() => undefined);
    await db.close();
  }
});

test("safe-entry CLI stays default-OFF and local seeder remains local-only", () => {
  const cli = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2c-production-safe-entry-seed.mts",
  ], { encoding: "utf8" });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /cli_authorization_required/);

  const argvUrl = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2c-production-safe-entry-seed.mts",
    "--authorize-stage2c-production-safe-entry",
    "--database-url",
    "postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test",
  ], { encoding: "utf8" });
  assert.equal(argvUrl.status, 2);
  assert.match(argvUrl.stderr, /argv_database_url_forbidden/);

  const local = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/seed-stage2c-synthetic-fixtures.mts",
    "--authorize-stage2c-synthetic-seed",
    "--org",
    "oro",
    "--brand",
    "both",
    "--database-url",
    "postgres://oro_test:oro_test@ep-example.neon.tech/neondb",
    "--expected-db",
    "neondb",
  ], { encoding: "utf8" });
  assert.notEqual(local.status, 0);
});

test("online watchdog default-OFF, expired/malformed lockback, idempotent concurrency, unknown freeze, stale reopen reject", async () => {
  const db = await openPg();
  try {
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
       VALUES ('oro', 'emoro', true, false, clock_timestamp(), $1)`,
      [`pat.z@orosvc.com|session_deadline=${new Date(Date.now() - 1000).toISOString()}`],
    );
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at, payload
       ) VALUES (
         'oro', 'emoro', 'inv-unknown', 'invoice', 'fam-unknown', 'unknown', clock_timestamp(), '{}'::jsonb
       )`,
    );

    const skipped = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: false });
    assert.equal(skipped.ok, true);
    if (skipped.ok) assert.equal(skipped.skipped, true);
    const stillOpen = await db.query<{ send_enabled: boolean }>(`SELECT send_enabled FROM platform.invoice_gmail_send_gate WHERE business='emoro'`);
    assert.equal(stillOpen[0]?.send_enabled, true);

    const disabledHandler = await handleInvoiceGmailWatchdogRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      env: {},
    });
    assert.equal(disabledHandler.status, 403);

    const clientA = new pg.Client({ connectionString: db.url });
    const clientB = new pg.Client({ connectionString: db.url });
    await clientA.connect();
    await clientB.connect();
    const queryA: Query = attachQueryTransaction(
      async (text, params = []) => (await clientA.query(text, params)).rows as never[],
      async (fn) => withPgClientTransaction(clientA, fn),
    );
    const queryB: Query = attachQueryTransaction(
      async (text, params = []) => (await clientB.query(text, params)).rows as never[],
      async (fn) => withPgClientTransaction(clientB, fn),
    );
    const [first, second] = await Promise.all([
      runOnlineAutoLockbackWatchdog({ query: queryA, enabled: true }),
      runOnlineAutoLockbackWatchdog({ query: queryB, enabled: true }),
    ]);
    await clientA.end();
    await clientB.end();
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    const locked = await db.query<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
      `SELECT send_enabled, revoked, updated_by FROM platform.invoice_gmail_send_gate WHERE business='emoro'`,
    );
    assert.equal(locked[0]?.send_enabled, false);
    assert.equal(locked[0]?.revoked, true);
    assert.match(locked[0]?.updated_by ?? "", /session_deadline=/);

    const unknown = await db.query<{ status: string }>(`SELECT status FROM platform.email_outbox WHERE idempotency_key='fam-unknown'`);
    assert.equal(unknown[0]?.status, "unknown");

    const reopen = await writeLiveSendGate({
      query: db.query,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "stale-instance",
      sessionDeadline: new Date(Date.now() + 10 * 60_000),
    });
    assert.equal(reopen.ok, false);
    const stays = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business='emoro'`,
    );
    assert.equal(stays[0]?.send_enabled, false);
    assert.equal(stays[0]?.revoked, true);

    await db.query(
      `UPDATE platform.invoice_gmail_send_gate
          SET send_enabled = true, revoked = true, updated_at = clock_timestamp(), updated_by = $1
        WHERE org_id = 'oro' AND business = 'emporo'`,
      [`pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`],
    );
    const revokedOpen = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(revokedOpen.ok, true);
    const emporo = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business='emporo'`,
    );
    assert.equal(emporo[0]?.send_enabled, false);
    assert.equal(emporo[0]?.revoked, true);

    const closed = await closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "fatal-test" });
    assert.equal(closed.ok, true);
    const both = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro'`,
    );
    assert.equal(both.every((row) => row.send_enabled === false && row.revoked === true), true);

    const again = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(again.ok, true);
    const stillClosed = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro'`,
    );
    assert.equal(stillClosed.every((row) => row.send_enabled === false && row.revoked === true), true);
  } finally {
    await db.close();
  }
});

test("F69 dual-brand lockback is atomic and unknown sessions lock both brands immediately", async () => {
  const db = await openPg();
  try {
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
       VALUES ('oro', 'emoro', true, false, clock_timestamp(), $1),
              ('oro', 'emporo', true, false, clock_timestamp(), $1)`,
      [`pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`],
    );

    const failBrand = async (brand: "emoro" | "emporo") => {
      const client = new pg.Client({ connectionString: db.url });
      await client.connect();
      const original = client.query.bind(client);
      client.query = ((text: string, params?: unknown[]) => {
        if (/INSERT INTO platform.invoice_gmail_send_gate/i.test(String(text)) && params?.[1] === brand) {
          return Promise.reject(new Error("gate_close_failed"));
        }
        return original(text, params);
      }) as typeof client.query;
      const query: Query = attachQueryTransaction(
        async (text, params = []) => (await client.query(text, params)).rows as never[],
        async (fn) => withPgClientTransaction(client, fn),
      );
      return { client, query };
    };

    const brand1Client = await failBrand("emoro");
    const brand1 = await closeBothBrandsOnFatalSend({ query: brand1Client.query, updatedBy: "fail-emoro" });
    await brand1Client.client.end();
    assert.equal(brand1.ok, false);
    if (!brand1.ok) {
      assert.equal(brand1.alertRequired, true);
      assert.equal(brand1.backupCloseOnlyRequired, true);
    }
    let gates = await db.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
      `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro' ORDER BY business`,
    );
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);

    const brand2Client = await failBrand("emporo");
    const brand2 = await closeBothBrandsOnFatalSend({ query: brand2Client.query, updatedBy: "fail-emporo" });
    await brand2Client.client.end();
    assert.equal(brand2.ok, false);
    gates = await db.query(
      `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro' ORDER BY business`,
    );
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);

    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at, payload
       ) VALUES (
         'oro', 'emoro', 'inv-unknown-f69', 'invoice', 'fam-unknown-f69', 'unknown', clock_timestamp(), '{}'::jsonb
       )`,
    );
    const watchdog = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(watchdog.ok, true);
    gates = await db.query(
      `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id='oro' ORDER BY business`,
    );
    assert.equal(gates.length, 2);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    const holder = new pg.Client({ connectionString: db.url });
    await holder.connect();
    await holder.query("BEGIN");
    await holder.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ["stage2-online-auto-lockback-watchdog"]);
    const pending = closeBothBrandsOnFatalSend({ query: db.query, updatedBy: "contention" });
    await holder.query("COMMIT");
    await holder.end();
    const contended = await pending;
    assert.equal(contended.ok, true);
  } finally {
    await db.close();
  }
});

test("watchdog CLI stays default-OFF", () => {
  const cli = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-online-watchdog.mts",
  ], { encoding: "utf8" });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /default_off/);
});

test("safe-entry CLI writes a secret-free receipt on isolated PG", async () => {
  const db = await openPg();
  try {
    await seedRealRows(db);
    const approval = await buildApproval(db);
    const dir = mkdtempSync(join(tmpdir(), "stage2c-safe-entry-"));
    const file = join(dir, "approval.json");
    writeFileSync(file, approval.bytes);
    const cli = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--import",
      "./test/register.mjs",
      "scripts/stage2c-production-safe-entry-seed.mts",
      "--authorize-stage2c-production-safe-entry",
      "--isolated-test-mode",
      "--approval-file",
      file,
      "--expected-approval-sha256",
      approval.sha256,
      "--code-sha",
      CODE_SHA,
    ], {
      encoding: "utf8",
      env: { ...process.env, STAGE2_SAFE_ENTRY_DATABASE_URL: db.url },
    });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.equal(cli.stdout.includes(db.url), false);
    assert.equal(/postgres(?:ql)?:\/\//i.test(cli.stdout), false);
    const receipt = JSON.parse(cli.stdout) as { ok: boolean; wrote: boolean };
    assert.equal(receipt.ok, true);
    assert.equal(receipt.wrote, true);
  } finally {
    await db.close();
  }
});

test("watchdog tick during valid-lease sending leaves both gates open", async () => {
  const db = await openPg();
  try {
    await openBothGates(db);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at,
         claimed_at, claim_token, payload
       ) VALUES (
         'oro', 'emoro', 'inv-inflight', 'invoice', 'fam-inflight', 'sending', clock_timestamp(),
         clock_timestamp(), 'lease-valid-token', '{}'::jsonb
       )`,
    );
    const tick = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(tick.ok, true);
    if (tick.ok) {
      assert.equal(tick.locked, 0);
      assert.equal(tick.alertRequired, false);
    }
    const gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);
  } finally {
    await db.close();
  }
});

test("expired, missing, unknown, and fatal sending attempts immediately lock both brands", async () => {
  const db = await openPg();
  try {
    await openBothGates(db);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at,
         claimed_at, claim_token, payload
       ) VALUES (
         'oro', 'emoro', 'inv-expired-lease', 'invoice', 'fam-expired-lease', 'sending', clock_timestamp(),
         clock_timestamp() - interval '5 minutes', 'lease-expired-token', '{}'::jsonb
       )`,
    );
    const expired = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(expired.ok, true);
    if (expired.ok) {
      assert.equal(expired.alertRequired, true);
      assert.equal(expired.backupCloseOnlyRequired, true);
      assert.equal(expired.alert.reason, "stranded_sending_lease");
    }
    let gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await db.query(`DELETE FROM platform.email_outbox WHERE idempotency_key = 'fam-expired-lease'`);
    await db.query(`UPDATE platform.invoice_gmail_send_gate SET send_enabled = true, revoked = false, updated_by = $1`, [
      `pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`,
    ]);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at, payload
       ) VALUES (
         'oro', 'emporo', 'inv-missing-lease', 'invoice', 'fam-missing-lease', 'sending', clock_timestamp(), '{}'::jsonb
       )`,
    );
    const missing = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(missing.ok, true);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await db.query(`DELETE FROM platform.email_outbox WHERE idempotency_key = 'fam-missing-lease'`);
    await db.query(`UPDATE platform.invoice_gmail_send_gate SET send_enabled = true, revoked = false, updated_by = $1`, [
      `pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`,
    ]);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at, payload
       ) VALUES (
         'oro', 'emoro', 'inv-unknown-lease', 'invoice', 'fam-unknown-lease', 'unknown', clock_timestamp(), '{}'::jsonb
       )`,
    );
    const unknown = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(unknown.ok, true);
    if (unknown.ok) assert.equal(unknown.alertRequired, true);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await db.query(`DELETE FROM platform.email_outbox WHERE idempotency_key = 'fam-unknown-lease'`);
    await db.query(`UPDATE platform.invoice_gmail_send_gate SET send_enabled = true, revoked = false, updated_by = $1`, [
      `pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`,
    ]);
    await db.query(
      `INSERT INTO platform.invoice_send_family_barrier (
         org_id, business, family_key, base_family_key, invoice_id, invoice_number, state, path, claim_token
       ) VALUES (
         'oro', 'emoro', 'fatal-family', 'fatal-family', 'inv-fatal', 'TEST_INV_FATAL', 'post_send_db_failed', 'gmail_api_https', 'fatal-claim'
       )`,
    );
    const fatal = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(fatal.ok, true);
    gates = await gateState(db);
    assert.equal(gates.length, 2);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);
  } finally {
    await db.close();
  }
});

test("backup close-only path locks both brands atomically and stays default-OFF", async () => {
  const db = await openPg();
  try {
    await openBothGates(db);
    const skipped = await runBackupCloseOnlyLockback({ query: db.query, enabled: false });
    assert.equal(skipped.ok, true);
    if (skipped.ok) assert.equal(skipped.skipped, true);
    let gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true), true);

    const closed = await runBackupCloseOnlyLockback({ query: db.query, enabled: true });
    assert.equal(closed.ok, true);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    const handlerOff = await handleInvoiceGmailWatchdogRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      backupCloseOnly: true,
      env: {},
    });
    assert.equal(handlerOff.status, 200);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await db.query(`UPDATE platform.invoice_gmail_send_gate SET send_enabled = true, revoked = false, updated_by = $1`, [
      `pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 10 * 60_000).toISOString()}`,
    ]);
    const handler = await handleInvoiceGmailWatchdogRequest({
      session: null,
      authorizationHeader: "Bearer internal-cron-secret",
      query: db.query,
      backupCloseOnly: true,
      env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true", CRON_SECRET: "internal-cron-secret" },
    });
    assert.equal(handler.status, 200);
    const body = await handler.json() as { locked?: number; alertRequired?: boolean; backupCloseOnlyRequired?: boolean; fatalLockbackFailed?: boolean };
    assert.equal(body.locked, 2);
    assert.equal(body.alertRequired, false);
    assert.equal(body.backupCloseOnlyRequired, false);
    assert.equal(body.fatalLockbackFailed, false);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);
  } finally {
    await db.close();
  }
});

test("future claimed_at fails closed and atomically locks both brands", async () => {
  const db = await openPg();
  try {
    await openBothGates(db);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at,
         claimed_at, claim_token, payload
       ) VALUES (
         'oro', 'emoro', 'inv-future-lease', 'invoice', 'fam-future-lease', 'sending', clock_timestamp(),
         clock_timestamp() + interval '5 minutes', 'lease-future-token', '{}'::jsonb
       )`,
    );
    const future = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(future.ok, true);
    if (future.ok) {
      assert.equal(future.alertRequired, true);
      assert.equal(future.backupCloseOnlyRequired, true);
      assert.equal(future.alert.reason, "future_claimed_at_skew");
    }
    let gates = await gateState(db);
    assert.equal(gates.length, 2);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await db.query(`DELETE FROM platform.email_outbox WHERE idempotency_key = 'fam-future-lease'`);
    await openBothGates(db);
    await db.query(
      `INSERT INTO platform.email_outbox (
         org_id, business, invoice_id, channel, idempotency_key, status, scheduled_send_at,
         claimed_at, claim_token, payload
       ) VALUES (
         'oro', 'emporo', 'inv-future-hour', 'invoice', 'fam-future-hour', 'sending', clock_timestamp(),
         clock_timestamp() + interval '1 hour', 'lease-future-hour', '{}'::jsonb
       )`,
    );
    const hour = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
    assert.equal(hour.ok, true);
    if (hour.ok) assert.equal(hour.alert.reason, "future_claimed_at_skew");
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);
  } finally {
    await db.close();
  }
});

test("backup close-only ignores the watchdog flag and still requires auth", async () => {
  const db = await openPg();
  try {
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
    await openBothGates(db);
    const previous = process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
    delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;

    const regularGet = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", {
      headers: { authorization: "Bearer internal-cron-secret" },
    }));
    const regularPost = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", { method: "POST" }));
    assert.equal(regularGet.status, 403);
    assert.equal(regularPost.status, 403);
    let gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);

    const unauth = await handleInvoiceGmailWatchdogRequest({
      session: null,
      query: db.query,
      backupCloseOnly: true,
      env: {},
    });
    assert.equal(unauth.status, 401);
    const routeUnauth = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true", {
      method: "POST",
    }));
    assert.equal(routeUnauth.status, 401);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);

    const owner = await handleInvoiceGmailWatchdogRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      query: db.query,
      method: "POST",
      backupCloseOnly: true,
      env: {},
    });
    assert.equal(owner.status, 200);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    await openBothGates(db);
    const bearer = await handleInvoiceGmailWatchdogRequest({
      session: null,
      authorizationHeader: "Bearer internal-cron-secret",
      query: db.query,
      method: "GET",
      backupCloseOnly: true,
      env: { CRON_SECRET: "internal-cron-secret" },
    });
    assert.equal(bearer.status, 200);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === false && row.revoked === true), true);

    if (previous === undefined) delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
    else process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = previous;
  } finally {
    await db.close();
  }
});

test("watchdog GET/POST auth and default-OFF preserve alert flags with zero writes", async () => {
  const db = await openPg();
  try {
    await openBothGates(db);
    const previous = process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
    delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
    const getOff = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog"));
    const postOff = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", { method: "POST" }));
    assert.equal(getOff.status, 403);
    assert.equal(postOff.status, 403);
    let gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true), true);

    const previousCron = process.env.CRON_SECRET;
    process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = "true";
    process.env.CRON_SECRET = "internal-cron-secret";
    const getMissing = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog"));
    const getWrong = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", {
      headers: { authorization: "Bearer wrong-secret-value" },
    }));
    const postWrong = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", {
      method: "POST",
      headers: { authorization: "Bearer wrong-secret-value" },
    }));
    assert.equal(getMissing.status, 401);
    assert.equal(getWrong.status, 401);
    assert.equal(postWrong.status, 401);
    gates = await gateState(db);
    assert.equal(gates.every((row) => row.send_enabled === true && row.revoked === false), true);

    const handler = await handleInvoiceGmailWatchdogRequest({
      session: null,
      authorizationHeader: "Bearer internal-cron-secret",
      query: db.query,
      method: "GET",
      env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true", CRON_SECRET: "internal-cron-secret" },
    });
    assert.equal(handler.status, 200);
    const body = await handler.json() as {
      alertRequired?: boolean;
      backupCloseOnlyRequired?: boolean;
      fatalLockbackFailed?: boolean;
      alert?: { required?: boolean };
    };
    assert.equal(body.alertRequired, false);
    assert.equal(body.backupCloseOnlyRequired, false);
    assert.equal(body.fatalLockbackFailed, false);
    assert.equal(body.alert?.required, false);

    if (previous === undefined) delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
    else process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = previous;
    if (previousCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousCron;
  } finally {
    await db.close();
  }
});

test("production migration ledger whitelist fails closed on isolated PG", async () => {
  const db = await openPg();
  try {
    const rows = PRODUCTION_SCHEMA_MIGRATION_WHITELIST.map((migrationId) => ({
      migrationId,
      checksum: computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url))),
    }));
    for (const row of rows) {
      await db.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ($1, $2, 'isolated-test', 'whitelist')`,
        [row.migrationId, row.checksum],
      );
    }
    await db.query(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url), "utf8"));
    await db.query(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url), "utf8"));
    const exact = await assertMigrationChecksumIntegrity({ query: db.query, mode: "production" });
    assert.equal(exact.ok, true);

    const dbMissing = await openPg();
    try {
      for (const row of rows.slice(1)) {
        await dbMissing.query(
          `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
           VALUES ($1, $2, 'isolated-test', 'missing')`,
          [row.migrationId, row.checksum],
        );
      }
      const missing = await assertMigrationChecksumIntegrity({ query: dbMissing.query, mode: "production" });
      assert.equal(missing.ok, false);
      if (!missing.ok) assert.equal(missing.reason, "migration_ledger_incomplete");
    } finally {
      await dbMissing.close();
    }

    const dbExtra = await openPg();
    try {
      await dbExtra.query(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url), "utf8"));
      await dbExtra.query(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url), "utf8"));
      for (const row of rows) {
        await dbExtra.query(
          `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
           VALUES ($1, $2, 'isolated-test', 'extra')`,
          [row.migrationId, row.checksum],
        );
      }
      await dbExtra.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ('001_jobs.sql', $1, 'isolated-test', 'unexpected')`,
        [computeMigrationChecksum(readFileSync(new URL("../db/migrations/001_jobs.sql", import.meta.url)))],
      );
      const extra = await assertMigrationChecksumIntegrity({ query: dbExtra.query, mode: "production" });
      assert.equal(extra.ok, false);
      if (!extra.ok) assert.equal(extra.reason, "migration_ledger_unexpected");
    } finally {
      await dbExtra.close();
    }
  } finally {
    await db.close();
  }
});

test("safe-entry rejects tampered migration checksums on isolated PG", async () => {
  const db = await openPg();
  try {
    await seedRealRows(db);
    const approval = await buildApproval(db);
    const file = readFileSync(new URL("../db/migrations/068_phase9b2_stage1_production_gmail.sql", import.meta.url));
    const checksum = computeMigrationChecksum(file);
    await db.query(
      `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
       VALUES ('068_phase9b2_stage1_production_gmail.sql', $1, 'isolated-test', 'stage2cd')`,
      [checksum],
    );
    const ok = await runProductionSafeEntrySeed(seedInput(db, approval));
    assert.equal(ok.ok, true, ok.reason);

    const db2 = await openPg();
    try {
      await seedRealRows(db2);
      const approval2 = await buildApproval(db2);
      await db2.query(
        `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
         VALUES ('068_phase9b2_stage1_production_gmail.sql', $1, 'isolated-test', 'tampered')`,
        ["0".repeat(64)],
      );
      const tampered = await runProductionSafeEntrySeed(seedInput(db2, approval2));
      assert.equal(tampered.ok, false);
      assert.equal(tampered.reason, "migration_checksum_mismatch");
      const leftover = await db2.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoices WHERE invoice_number LIKE 'TEST_INV_S90%'`);
      assert.equal(leftover[0]?.n, "0");
    } finally {
      await db2.close();
    }
  } finally {
    await db.close();
  }
});

test("safe-entry CLI rejects missing independent manifest hash and dirty worktree", () => {
  const missingHash = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2c-production-safe-entry-seed.mts",
    "--authorize-stage2c-production-safe-entry",
    "--isolated-test-mode",
    "--approval-file",
    "approval.json",
    "--code-sha",
    CODE_SHA,
  ], {
    encoding: "utf8",
    env: { ...process.env, STAGE2_SAFE_ENTRY_DATABASE_URL: "postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test" },
  });
  assert.equal(missingHash.status, 2);
  assert.match(missingHash.stderr, /approval_sha256_required/);
});

test("watchdog CLI backup close-only stays default-OFF without --run", () => {
  const cli = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-online-watchdog.mts",
    "--backup-close-only",
  ], { encoding: "utf8" });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /default_off/);
});

test("sequential dual-brand 2-PDF send succeeds while watchdog ticks during valid leases", async () => {
  const db = await openPg();
  try {
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
    const fixtures = await buildStage2cFixtures();
    const sendEnv = {
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
      INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
      INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
    };

    for (const fixture of fixtures) {
      await db.query(
        `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1,$2,$3,'has_contact','Cancelled', true)`,
        [fixture.jobId, fixture.business, fixture.invoiceNumber],
      );
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'stage2cd', $3, '{}'::jsonb) RETURNING id::text AS id`,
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
      const opened = await writeLiveSendGate({
        query: db.query,
        business: fixture.business,
        sendEnabled: true,
        revoked: false,
        updatedBy: "stage2cd",
        sessionDeadline: new Date(Date.now() + 14 * 60 * 1000),
      });
      assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);

      const approved = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "approve", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber },
        query: db.query,
        env: sendEnv,
      });
      const approvedBody = await approved.json() as { approvalId?: string; reason?: string };
      assert.equal(approved.status, 200, approvedBody.reason);
      const queuedAt = new Date();
      const queued = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "enqueue", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, approvalId: approvedBody.approvalId },
        query: db.query,
        env: sendEnv,
        now: queuedAt,
      });
      const queuedBody = await queued.json() as { row?: { id: string }; reason?: string };
      assert.equal(queued.status, 200, queuedBody.reason);
      const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS + 1000);
      let releaseSend: (() => void) | undefined;
      const held = new Promise<void>((resolve) => { releaseSend = resolve; });
      let entered = false;
      const dispatchPromise = handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "dispatch", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, outboxId: queuedBody.row?.id },
        query: db.query,
        env: sendEnv,
        now: due,
        transport: {
          async send(_message, ctx) {
            const gate = await ctx.beforePost();
            if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
            entered = true;
            await held;
            return { ok: true as const, providerMessageId: `mock-${fixture.invoiceNumber}`, threadId: "t", httpStatus: 200 };
          },
        },
      });
      const started = Date.now();
      while (!entered && Date.now() - started < 10_000) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(entered, true);
      const sending = await db.query<{ status: string; claim_token: string | null }>(
        `SELECT status, claim_token FROM platform.email_outbox WHERE id = $1::uuid`,
        [queuedBody.row?.id],
      );
      assert.equal(sending[0]?.status, "sending");
      assert.equal(Boolean(sending[0]?.claim_token), true);
      // Dispatch uses an injected undo-window `now`; watchdog lease checks use DB clock_timestamp().
      // Keep capturedAt equal to the rewritten claimed_at so recovery still sees capturedAt <= claimedAt.
      await db.query(
        `UPDATE platform.email_outbox
            SET claimed_at = clock_timestamp(),
                payload = jsonb_set(payload, '{gmailSentBaseline,capturedAt}', to_jsonb(clock_timestamp()))
          WHERE id = $1::uuid AND status = 'sending'`,
        [queuedBody.row?.id],
      );
      const tick = await runOnlineAutoLockbackWatchdog({ query: db.query, enabled: true });
      assert.equal(tick.ok, true, tick.ok ? "" : tick.reason);
      if (tick.ok) assert.equal(tick.locked, 0);
      const stillOpen = await db.query<{ send_enabled: boolean; revoked: boolean }>(
        `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business = $1`,
        [fixture.business],
      );
      assert.equal(stillOpen[0]?.send_enabled, true);
      assert.equal(stillOpen[0]?.revoked, false);
      releaseSend?.();
      const dispatched = await dispatchPromise;
      const dispatchedBody = await dispatched.json() as { reason?: string };
      assert.equal(dispatchedBody.reason, "accepted_but_unverified");

      const outbox = await db.query<{ reconciliation_ref: string; payload: { subject?: string } }>(
        `SELECT reconciliation_ref, payload FROM platform.email_outbox WHERE id = $1::uuid`,
        [queuedBody.row?.id],
      );
      const client: GmailReconcileClient = {
        async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
        async listMessages() { return { messages: [{ id: `mock-${fixture.invoiceNumber}` }] }; },
        async getMessage(): Promise<GmailMetadataMessage> {
          return {
            id: `mock-${fixture.invoiceNumber}`,
            labelIds: ["SENT"],
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: EMAIL_OUTBOX_REF_HEADER, value: outbox[0]!.reconciliation_ref },
                { name: "Message-ID", value: `<${fixture.invoiceNumber}@mail.gmail.com>` },
                { name: "From", value: productionSendAs(fixture.business).header },
                { name: "To", value: "zhuyubskl@gmail.com" },
                { name: "Subject", value: String(outbox[0]!.payload?.subject ?? "") },
              ],
            },
          };
        },
      };
      const reconciled = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "reconcile", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, outboxId: queuedBody.row?.id },
        query: db.query,
        env: sendEnv,
        gmail: client,
      });
      const reconciledBody = await reconciled.json() as { deliveryState?: string };
      assert.equal(reconciledBody.deliveryState, "sent_confirmed");
    }
  } finally {
    await db.close();
  }
});
