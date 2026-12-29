import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertApprovedDatabaseIdentity,
  assertCleanGitCheckout,
  assertMigrationChecksumIntegrity,
  FORBIDDEN_NEON_BRANCH_ID,
  inspectExecutingCodeTree,
  PRODUCTION_NEON_POOLER_HOST,
  PRODUCTION_SAFE_ENTRY_TARGET,
  PRODUCTION_SCHEMA_MIGRATION_WHITELIST,
  parseProductionSafeEntryApproval,
  parseSafeEntryDatabaseUrl,
  planSha256ForFixtures,
  prepareSafeEntryConnect,
  productionTlsModeAllowed,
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
  sendingLeaseInvalidReason,
  sendingLeaseIsValid,
  MAX_FUTURE_CLOCK_SKEW_MS,
  SENDING_LEASE_TTL_MS,
} from "@/lib/platform/gmail-production/watchdog";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { GET, POST } from "@/app/internal/api/platform/invoice-gmail/watchdog/route";
import { invoiceGmailProductionWatchdogEnabled as flagFromFlags } from "@/lib/platform/gmail-production/flags";
import { encodeGateUpdatedBy } from "@/lib/platform/gmail-production/send-gate";
import type { Query } from "@/lib/jobs/queries";

const CODE_SHA = readExecutingCodeSha() || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
const PRODUCTION_URL = "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=verify-full";
const CLEAN_GIT = {
  readHeadSha: () => CODE_SHA,
  readPorcelain: () => "",
  env: {},
};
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
    git: CLEAN_GIT,
  });
  assert.equal(badHash.ok, false);
  if (!badHash.ok) assert.equal(badHash.reason, "approval_sha256_mismatch");

  const forbiddenEndpoint = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-old-branch-a79cq56f.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=verify-full",
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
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
    git: CLEAN_GIT,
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
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.evil.example:5432/neondb?sslmode=verify-full",
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(samePrefix.ok, false);
  if (!samePrefix.ok) assert.equal(samePrefix.reason, "forbidden_endpoint_rejected");

  const noTls = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb",
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(noTls.ok, false);
  if (!noTls.ok) assert.equal(noTls.reason, "production_tls_required");

  const badPort = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:6543/neondb?sslmode=verify-full",
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(badPort.ok, false);
  if (!badPort.ok) assert.equal(badPort.reason, "production_port_rejected");

  const badRole = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: "postgres://wrong_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=verify-full",
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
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
    git: CLEAN_GIT,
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
  const getBody = await get.json() as { reason?: string; alertRequired?: boolean; backupCloseOnlyRequired?: boolean; fatalLockbackFailed?: boolean };
  const postBody = await post.json() as { reason?: string; alertRequired?: boolean; backupCloseOnlyRequired?: boolean; fatalLockbackFailed?: boolean };
  assert.equal(getBody.reason, "disabled");
  assert.equal(postBody.reason, "disabled");
  assert.equal(getBody.alertRequired, false);
  assert.equal(postBody.backupCloseOnlyRequired, false);
  assert.equal(postBody.fatalLockbackFailed, false);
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
  assert.match(seeder, /--expected-approval-sha256/);
  const online = readFileSync(new URL("../scripts/stage2cd-online-watchdog.mts", import.meta.url), "utf8");
  assert.equal(online.includes('arg("--database-url")'), false);
  assert.match(online, /--backup-close-only/);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("invoice-gmail/watchdog"), false);
  const approvalPack = readFileSync(new URL("../docs/stage2-offline-pack/stage2b-approval-pack.md", import.meta.url), "utf8");
  assert.match(approvalPack, /INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https:\/\/www\.googleapis\.com\/auth\/gmail\.metadata/);
  assert.equal(approvalPack.includes("INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata"), false);
  const migration = readFileSync(new URL("../db/migrations/068_phase9b2_stage1_production_gmail.sql", import.meta.url), "utf8");
  assert.match(migration, /invoice_gmail_send_gate/);
});

test("watchdog treats a valid unexpired sending lease as healthy in-flight", () => {
  const now = new Date("2026-12-28T00:10:00.000Z");
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: new Date(now.getTime() - 5_000),
    claimToken: "lease-token",
    now,
  }), true);
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: new Date(now.getTime() - SENDING_LEASE_TTL_MS - 1),
    claimToken: "lease-token",
    now,
  }), false);
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: null,
    claimToken: "lease-token",
    now,
  }), false);
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: now,
    claimToken: "",
    now,
  }), false);
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: new Date(now.getTime() + MAX_FUTURE_CLOCK_SKEW_MS),
    claimToken: "lease-token",
    now,
  }), true);
  assert.equal(sendingLeaseInvalidReason({
    status: "sending",
    claimedAt: new Date(now.getTime() + 5 * 60_000),
    claimToken: "lease-token",
    now,
  }), "future_claimed_at_skew");
  assert.equal(sendingLeaseIsValid({
    status: "sending",
    claimedAt: new Date(now.getTime() + 60 * 60_000),
    claimToken: "lease-token",
    now,
  }), false);
});

test("watchdog GET requires exact bearer and preserves alert flags on auth failure", async () => {
  const writes: string[] = [];
  const query = (async (sql: string) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(sql)) writes.push(sql);
    return [];
  }) as Query;
  const missing = await handleInvoiceGmailWatchdogRequest({
    session: { email: "pat.z@orosvc.com", name: "Pat" },
    query,
    method: "GET",
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true", CRON_SECRET: "internal-cron-secret" },
  });
  assert.equal(missing.status, 401);
  const missingBody = await missing.json() as { alertRequired?: boolean; backupCloseOnlyRequired?: boolean };
  assert.equal(missingBody.alertRequired, false);
  const wrong = await handleInvoiceGmailWatchdogRequest({
    session: null,
    authorizationHeader: "Bearer wrong-secret-value",
    query,
    method: "GET",
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true", CRON_SECRET: "internal-cron-secret" },
  });
  assert.equal(wrong.status, 401);
  const postWrong = await handleInvoiceGmailWatchdogRequest({
    session: null,
    authorizationHeader: "Bearer wrong-secret-value",
    query,
    method: "POST",
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true", CRON_SECRET: "internal-cron-secret" },
  });
  assert.equal(postWrong.status, 401);
  assert.equal(writes.length, 0);
});

test("safe-entry rejects dirty worktree, env SHA spoof, pooler host, and non-verify-full TLS", () => {
  assert.equal(assertCleanGitCheckout(" M src/lib/example.ts").ok, false);
  const dirty = inspectExecutingCodeTree({
    mode: "production",
    deps: { readHeadSha: () => CODE_SHA, readPorcelain: () => "?? untracked.txt", env: {} },
  });
  assert.equal(dirty.ok, false);
  if (!dirty.ok) assert.equal(dirty.reason, "dirty_worktree_rejected");

  const approval = sampleApproval({
    window_start: new Date(Date.now() - 60_000).toISOString(),
    window_end: new Date(Date.now() + 30 * 60_000).toISOString(),
    target: { ...PRODUCTION_SAFE_ENTRY_TARGET },
  });
  const bytes = Buffer.from(JSON.stringify(approval), "utf8");
  const sha = sha256Hex(bytes);

  const dirtyConnect = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: { readHeadSha: () => CODE_SHA, readPorcelain: () => "M dirty", env: {} },
  });
  assert.equal(dirtyConnect.ok, false);
  if (!dirtyConnect.ok) assert.equal(dirtyConnect.reason, "dirty_worktree_rejected");

  const spoof = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: {
      readHeadSha: () => CODE_SHA,
      readPorcelain: () => "",
      env: { VERCEL_GIT_COMMIT_SHA: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    },
  });
  assert.equal(spoof.ok, false);
  if (!spoof.ok) assert.equal(spoof.reason, "env_code_sha_spoof_rejected");

  const missingHash = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: "",
    databaseUrl: PRODUCTION_URL,
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(missingHash.ok, false);
  if (!missingHash.ok) assert.equal(missingHash.reason, "approval_sha256_mismatch");

  const pooler = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: `postgres://neondb_owner:secret@${PRODUCTION_NEON_POOLER_HOST}:5432/neondb?sslmode=verify-full`,
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(pooler.ok, false);
  if (!pooler.ok) assert.equal(pooler.reason, "production_pooler_host_rejected");

  for (const sslmode of ["disable", "allow", "prefer", "require", "verify-ca"]) {
    const rejected = prepareSafeEntryConnect({
      approvalBytes: bytes,
      approvalSha256: sha,
      databaseUrl: `postgres://neondb_owner:secret@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech:5432/neondb?sslmode=${sslmode}`,
      mode: "production",
      expectedCodeSha: CODE_SHA,
      git: CLEAN_GIT,
    });
    assert.equal(rejected.ok, false, sslmode);
    if (!rejected.ok) assert.equal(rejected.reason, "production_tls_verification_required", sslmode);
  }
  assert.equal(productionTlsModeAllowed("verify-full"), true);
  assert.equal(productionTlsModeAllowed("require"), false);

  const noVerify = prepareSafeEntryConnect({
    approvalBytes: bytes,
    approvalSha256: sha,
    databaseUrl: `${PRODUCTION_URL}&rejectUnauthorized=false`,
    mode: "production",
    expectedCodeSha: CODE_SHA,
    git: CLEAN_GIT,
  });
  assert.equal(noVerify.ok, false);
  if (!noVerify.ok) assert.equal(noVerify.reason, "production_tls_verification_required");
});

test("migration checksum helper fails closed on mismatch or missing file", async () => {
  const mismatch = await assertMigrationChecksumIntegrity({
    query: (async () => [{ migration_id: "068_phase9b2_stage1_production_gmail.sql", checksum: "0".repeat(64) }]) as Query,
    mode: "isolated",
  });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.equal(mismatch.reason, "migration_checksum_mismatch");

  const missing = await assertMigrationChecksumIntegrity({
    query: (async () => [{ migration_id: "999_does_not_exist.sql", checksum: "a".repeat(64) }]) as Query,
    mode: "isolated",
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, "migration_file_missing");
});

function productionLedgerRows(ids: readonly string[] = PRODUCTION_SCHEMA_MIGRATION_WHITELIST) {
  return ids.map((migrationId) => ({
    migration_id: migrationId,
    checksum: computeMigrationChecksum(readFileSync(new URL(`../db/migrations/${migrationId}`, import.meta.url))),
  }));
}

function productionLedgerQuery(ids: readonly string[] = PRODUCTION_SCHEMA_MIGRATION_WHITELIST): Query {
  const post069 = ids.includes("069_phase9b2_stage2cd_session_recovery.sql");
  const post070 = ids.includes("070_phase9b2_stage2cd_production_admission.sql");
  return (async (sql: string) => {
    if (sql.includes("schema_migrations") && sql.includes("checksum") && sql.includes("migration_id =")) {
      return post070 ? productionLedgerRows(ids).filter((row) => row.migration_id.startsWith("070_")) : [];
    }
    if (sql.includes("schema_migrations") && sql.includes("checksum")) return productionLedgerRows(ids);
    if (sql.includes("invoice_gmail_admission_receipt") && sql.includes("invoice_gmail_deployment_binding")) {
      return [{ receipts: post070, binding: post070 }];
    }
    if (sql.includes("information_schema.columns")) return [{ n: post070 ? 6 : 0 }];
    if (sql.includes("pg_constraint")) return [{ n: post070 ? 5 : 0 }];
    if (sql.includes("invoice_gmail_admission_receipt")) return [{ present: post070 }];
    if (sql.includes("to_regclass")) return [{ present: post069 ? 4 : 0 }];
    if (sql.includes("pg_trigger") && sql.includes("AS n")) return [{ n: post070 ? 2 : 0 }];
    if (sql.includes("pg_trigger")) return [{ present: post069 ? 4 : 0 }];
    return [];
  }) as Query;
}

test("production migration ledger requires the exact 8-migration whitelist", async () => {
  assert.equal(PRODUCTION_SCHEMA_MIGRATION_WHITELIST.length, 9);
  const pre069 = await assertMigrationChecksumIntegrity({
    query: productionLedgerQuery(PRODUCTION_SCHEMA_MIGRATION_WHITELIST.slice(0, 7)),
    mode: "production",
  });
  assert.equal(pre069.ok, true);
  const post069 = await assertMigrationChecksumIntegrity({
    query: productionLedgerQuery(PRODUCTION_SCHEMA_MIGRATION_WHITELIST.slice(0, 8)),
    mode: "production",
  });
  assert.equal(post069.ok, true);
  const exact = await assertMigrationChecksumIntegrity({
    query: productionLedgerQuery(),
    mode: "production",
  });
  assert.equal(exact.ok, true);

  const missing = await assertMigrationChecksumIntegrity({
    query: productionLedgerQuery(PRODUCTION_SCHEMA_MIGRATION_WHITELIST.slice(1)),
    mode: "production",
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, "migration_ledger_incomplete");

  const unexpected = await assertMigrationChecksumIntegrity({
    query: (async () => [
      ...productionLedgerRows(),
      {
        migration_id: "001_jobs.sql",
        checksum: computeMigrationChecksum(readFileSync(new URL("../db/migrations/001_jobs.sql", import.meta.url))),
      },
    ]) as Query,
    mode: "production",
  });
  assert.equal(unexpected.ok, false);
  if (!unexpected.ok) assert.equal(unexpected.reason, "migration_ledger_unexpected");
});

test("backup close-only stays available when the watchdog flag is OFF", async () => {
  const writes: string[] = [];
  const query = (async (sql: string) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(sql)) writes.push(sql);
    return [];
  }) as Query;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";

  const regularOff = await handleInvoiceGmailWatchdogRequest({
    session: { email: "pat.z@orosvc.com", name: "Pat" },
    query,
    env: {},
  });
  assert.equal(regularOff.status, 403);

  const unauth = await handleInvoiceGmailWatchdogRequest({
    session: null,
    query,
    backupCloseOnly: true,
    env: {},
  });
  assert.equal(unauth.status, 401);
  const unauthBody = await unauth.json() as { reason?: string };
  assert.equal(unauthBody.reason, "unauthorized");

  const wrongBearer = await handleInvoiceGmailWatchdogRequest({
    session: null,
    authorizationHeader: "Bearer wrong-secret-value",
    query,
    method: "POST",
    backupCloseOnly: true,
    env: { CRON_SECRET: "internal-cron-secret" },
  });
  assert.equal(wrongBearer.status, 401);
  assert.equal(writes.length, 0);

  const previous = process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  const routeUnauth = await GET(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true"));
  const routeWrong = await POST(new Request("https://example.test/internal/api/platform/invoice-gmail/watchdog?backup_close_only=true", {
    method: "POST",
    headers: { authorization: "Bearer wrong-secret-value" },
  }));
  assert.equal(routeUnauth.status, 401);
  assert.equal(routeWrong.status, 401);
  if (previous === undefined) delete process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED;
  else process.env.INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED = previous;
});
