import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertApprovedDatabaseIdentity,
  FORBIDDEN_NEON_BRANCH_ID,
  PRODUCTION_SAFE_ENTRY_TARGET,
  parseProductionSafeEntryApproval,
  parseSafeEntryDatabaseUrl,
  planSha256ForFixtures,
  prepareSafeEntryConnect,
  readExecutingCodeSha,
  receiptContainsSecrets,
  sha256Hex,
  verifyApprovalManifestBytes,
} from "@/lib/platform/gmail-production/production-safe-entry";
import {
  authorizeWatchdogCaller,
  gateRequiresLockback,
  handleInvoiceGmailWatchdogRequest,
  invoiceGmailProductionWatchdogEnabled,
} from "@/lib/platform/gmail-production/watchdog";
import { GET, POST } from "@/app/internal/api/platform/invoice-gmail/watchdog/route";
import { invoiceGmailProductionWatchdogEnabled as flagFromFlags } from "@/lib/platform/gmail-production/flags";
import { encodeGateUpdatedBy } from "@/lib/platform/gmail-production/send-gate";
import type { Query } from "@/lib/jobs/queries";

const CODE_SHA = readExecutingCodeSha() || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
const PRODUCTION_URL = "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=require";
const FIXTURES = [
  {
    invoice_number: "TEST_INV_S901",
    business: "emoro",
    job_id: "stage2c-synthetic-emoro",
    notion_id: "stage2c-notion-s901",
    org_id: "oro",
    tax_sha256: "a".repeat(64),
    companion_sha256: "b".repeat(64),
  },
  {
    invoice_number: "TEST_INV_S902",
    business: "emporo",
    job_id: "stage2c-synthetic-emporo",
    notion_id: "stage2c-notion-s902",
    org_id: "oro",
    tax_sha256: "c".repeat(64),
    companion_sha256: "d".repeat(64),
  },
];

function sampleApproval(overrides: Record<string, unknown> = {}) {
  return {
    kind: "stage2c-production-safe-entry-approval",
    window_start: "2026-12-28T00:00:00.000Z",
    window_end: "2026-12-28T01:00:00.000Z",
    org_id: "oro",
    code_sha: CODE_SHA,
    plan_sha256: planSha256ForFixtures(FIXTURES.map((fixture) => ({
      invoiceNumber: fixture.invoice_number,
      taxSha256: fixture.tax_sha256,
      companionSha256: fixture.companion_sha256,
    }))),
    target: {
      project: "isolated-pg18",
      branch: "isolated-rehearsal",
      endpoint: "127.0.0.1",
      database: "a2_test",
      role: "oro_test",
    },
    fixtures: FIXTURES,
    ...overrides,
  };
}

test("watchdog flag stays default-OFF unless the exact string true", () => {
  assert.equal(invoiceGmailProductionWatchdogEnabled({}), false);
  assert.equal(flagFromFlags({ INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "TRUE" }), false);
  assert.equal(flagFromFlags({ INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" }), true);
});

test("approval SHA-256 mismatch is rejected before parse writes", () => {
  const bytes = Buffer.from(JSON.stringify(sampleApproval()), "utf8");
  const verified = verifyApprovalManifestBytes({ bytes, expectedSha256: "0".repeat(64), mode: "isolated" });
  assert.equal(verified.ok, false);
  if (!verified.ok) assert.equal(verified.reason, "approval_sha256_mismatch");
});

test("approval manifest parser rejects forbidden branch and incomplete identity", () => {
  const forbidden = sampleApproval({
    target: {
      project: "p",
      branch: FORBIDDEN_NEON_BRANCH_ID,
      endpoint: "e",
      database: "d",
      role: "r",
    },
  });
  const parsed = parseProductionSafeEntryApproval(forbidden, "isolated");
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.equal(parsed.reason, "forbidden_branch_rejected");
  const missing = parseProductionSafeEntryApproval(sampleApproval({ target: { project: "p" } }), "isolated");
  assert.equal(missing.ok, false);
});

test("F63 pre-connect gate rejects bad hash, forbidden endpoint, empty metadata, and URL overrides", () => {
  const approval = sampleApproval({
    window_start: new Date(Date.now() - 60_000).toISOString(),
    window_end: new Date(Date.now() + 30 * 60_000).toISOString(),
    target: { ...PRODUCTION_SAFE_ENTRY_TARGET },
  });
  const bytes = Buffer.from(JSON.stringify(approval), "utf8");
  const sha = sha256Hex(bytes);
  const badHash = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: "f".repeat(64),
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(badHash.ok, false);
  if (!badHash.ok) assert.equal(badHash.reason, "approval_sha256_mismatch");

  const forbiddenEndpoint = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-old-branch-a79cq56f.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=require",
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(forbiddenEndpoint.ok, false);
  if (!forbiddenEndpoint.ok) assert.equal(forbiddenEndpoint.reason, "forbidden_endpoint_rejected");

  const empty = sampleApproval({
    window_start: new Date(Date.now() - 60_000).toISOString(),
    window_end: new Date(Date.now() + 30 * 60_000).toISOString(),
    target: { project: "", branch: "", endpoint: "", database: "neondb", role: "neondb_owner" },
  });
  const emptyBytes = Buffer.from(JSON.stringify(empty), "utf8");
  const emptyMeta = prepareSafeEntryConnect({
    approvalBytes: emptyBytes,
    approvalSha256: sha256Hex(emptyBytes),
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(emptyMeta.ok, false);
  if (!emptyMeta.ok) assert.equal(emptyMeta.reason, "empty_production_metadata_rejected");

  const override = parseSafeEntryDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test?host=evil.example&options=endpoint%3Dfoo");
  assert.equal(override.ok, false);
  if (!override.ok) assert.equal(override.reason, "database_url_query_override_refused");
});

test("F68 production identity, hostname, TLS, and actual code SHA fail closed", () => {
  const mismatch = assertApprovedDatabaseIdentity({
    live: {
      project: PRODUCTION_SAFE_ENTRY_TARGET.project,
      branch: PRODUCTION_SAFE_ENTRY_TARGET.branch,
      endpoint: "ep-other",
      endpointId: "ep-other",
      database: PRODUCTION_SAFE_ENTRY_TARGET.database,
      role: PRODUCTION_SAFE_ENTRY_TARGET.role,
      serverAddr: "10.0.0.1",
    },
    approved: { ...PRODUCTION_SAFE_ENTRY_TARGET },
    mode: "production",
    mappedEndpoint: PRODUCTION_SAFE_ENTRY_TARGET.endpoint,
  });
  assert.equal(mismatch.ok, false);

  const missingEndpoint = assertApprovedDatabaseIdentity({
    live: {
      project: PRODUCTION_SAFE_ENTRY_TARGET.project,
      branch: PRODUCTION_SAFE_ENTRY_TARGET.branch,
      endpoint: "10.0.0.1",
      endpointId: "",
      database: PRODUCTION_SAFE_ENTRY_TARGET.database,
      role: PRODUCTION_SAFE_ENTRY_TARGET.role,
      serverAddr: "10.0.0.1",
    },
    approved: { ...PRODUCTION_SAFE_ENTRY_TARGET },
    mode: "production",
    mappedEndpoint: PRODUCTION_SAFE_ENTRY_TARGET.endpoint,
  });
  assert.equal(missingEndpoint.ok, false);
  if (!missingEndpoint.ok) assert.equal(missingEndpoint.reason, "missing_endpoint_id");

  const approval = sampleApproval({
    window_start: new Date(Date.now() - 60_000).toISOString(),
    window_end: new Date(Date.now() + 30 * 60_000).toISOString(),
    target: { ...PRODUCTION_SAFE_ENTRY_TARGET },
  });
  const bytes = Buffer.from(JSON.stringify(approval), "utf8");
  const sha = sha256Hex(bytes);
  const samePrefix = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.evil.example:5432/neondb?sslmode=require",
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(samePrefix.ok, false);
  if (!samePrefix.ok) assert.equal(samePrefix.reason, "forbidden_endpoint_rejected");

  const noTls = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb",
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(noTls.ok, false);
  if (!noTls.ok) assert.equal(noTls.reason, "production_tls_required");

  const badPort = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:6543/neondb?sslmode=require",
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(badPort.ok, false);
  if (!badPort.ok) assert.equal(badPort.reason, "production_port_rejected");

  const badRole = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://wrong_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=require",
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(badRole.ok, false);
  if (!badRole.ok) assert.equal(badRole.reason, "production_role_rejected");

  const badShaApproval = { ...approval, code_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const badShaBytes = Buffer.from(JSON.stringify(badShaApproval), "utf8");
  const badSha = prepareSafeEntryConnect({
    approvalBytes: badShaBytes,
    approvalSha256: sha256Hex(badShaBytes),
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
  });
  assert.equal(badSha.ok, false);
  if (!badSha.ok) assert.equal(badSha.reason, "approval_code_sha_mismatch");
});

test("watchdog lockback is fail-closed for missing, expired, remaining, ceiling, and revoked-open gates", () => {
  const now = new Date("2026-12-28T00:10:00.000Z");
  assert.equal(gateRequiresLockback({ sendEnabled: true, revoked: false, updatedBy: "pat", now }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: true,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:20:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:09:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:11:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:30:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:20:00.000Z")),
    now,
  }), false);
  assert.equal(gateRequiresLockback({ sendEnabled: false, revoked: true, updatedBy: "pat", now }), false);
});

test("watchdog handler rejects default-OFF and auth failure without writes", async () => {
  const writes: string[] = [];
  const query = (async (sql: string) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(sql)) writes.push(sql);
    return [];
  }) as Query;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
  const disabled = await handleInvoiceGmailWatchdogRequest({
    session: { email: "pat.z@orosvc.com", name: "Pat" },
    query,
    env: {},
  });
  assert.equal(disabled.status, 403);
  const disabledBody = await disabled.json() as { reason?: string };
  assert.equal(disabledBody.reason, "disabled");

  const unauth = await handleInvoiceGmailWatchdogRequest({
    session: null,
    query,
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" },
  });
  assert.equal(unauth.status, 401);

  const staff = await handleInvoiceGmailWatchdogRequest({
    session: { email: "staff@orosvc.com", name: "Staff" },
    query,
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" },
  });
  assert.equal(staff.status, 403);
  assert.equal(writes.length, 0);
});

test("F67 route GET and POST stay default-OFF with zero writes", async () => {
  const previous = process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  const get = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", {
    headers: { authorization: "Bearer internal-cron-secret" },
  }));
  const post = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog", { method: "POST" }));
  assert.equal(get.status, 403);
  assert.equal(post.status, 403);
  if (previous === undefined) delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  else process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = previous;
});

test("internal cron auth requires an exact bearer secret", () => {
  const denied = authorizeWatchdogCaller({
    session: null,
    authorizationHeader: "Bearer wrong-secret-value",
    cronSecret: "internal-cron-secret",
  });
  assert.equal(denied.ok, false);
  const allowed = authorizeWatchdogCaller({
    session: null,
    authorizationHeader: "Bearer internal-cron-secret",
    cronSecret: "internal-cron-secret",
  });
  assert.equal(allowed.ok, true);
});

test("receipt secret scanner flags connection strings", () => {
  assert.equal(receiptContainsSecrets({ ok: true, note: "clean" }), false);
  assert.equal(receiptContainsSecrets({ url: "postgres://oro_test:oro_test@127.0.0.1:5432/db" }), true);
  assert.equal(sha256Hex("abc").length, 64);
});

test("local seeder guard and vercel cron stay unchanged", () => {
  const local = readFileSync(new URL("../scripts/seed-stage2c-synthetic-fixtures.mts", import.meta.url), "utf8");
  assert.match(local, /--isolated-local/);
  assert.match(local, /assertLocalDatabaseUrl/);
  const watchdog = readFileSync(new URL("../scripts/stage2-gate-watchdog.mts", import.meta.url), "utf8");
  assert.match(watchdog, /assertLocalDatabaseUrl/);
  assert.match(watchdog, /default_off/);
  const seeder = readFileSync(new URL("../scripts/stage2c-production-safe-entry-seed.mts", import.meta.url), "utf8");
  assert.equal(seeder.includes('arg("--database-url")'), false);
  assert.match(seeder, /STAGE2_SAFE_ENTRY_DATABASE_URL/);
  const online = readFileSync(new URL("../scripts/stage2cd-online-watchdog.mts", import.meta.url), "utf8");
  assert.equal(online.includes('arg("--database-url")'), false);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("invoice-gmail/watchdog"), false);
  const migration = readFileSync(new URL("../db/migrations/068_phase9b2_stage1_production_gmail.sql", import.meta.url), "utf8");
  assert.match(migration, /invoice_gmail_send_gate/);
});
