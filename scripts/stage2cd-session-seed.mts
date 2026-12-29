/**
 * New controlled synthetic session seeder. Default-OFF. CLI-only.
 * Requires an independently approved raw manifest and --expected-approval-sha256.
 * Isolated and production modes mirror Stage 2C safe-entry connect guards.
 * Never sends email. Live execution HOLD. Does not apply migration 069.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { planSha256ForSessionFixtures, runControlledSessionSeed } from "@/lib/platform/gmail-production/session-recovery";
import {
  assertRecoveryDatabaseReady,
  endpointFromHostname,
  prepareRecoveryConnect,
  readApprovalFileBytes,
  STAGE2CD_RECOVERY_DATABASE_URL_ENV,
  STAGE2CD_SESSION_SEED_KIND,
} from "@/lib/platform/gmail-production/recovery-connect";
import { receiptContainsSecrets } from "@/lib/platform/gmail-production/production-safe-entry";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, reason, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}

if (!process.argv.includes("--run")) {
  console.log(JSON.stringify({ ok: true, skipped: true, reason: "default_off", note: "UNAPPROVED — offline ready only" }, null, 2));
  process.exit(0);
}
if (process.argv.includes("--database-url")) refuse("argv_database_url_forbidden");
if (!process.argv.includes("--authorize-stage2cd-session-seed")) refuse("cli_authorization_required");
const productionMode = process.argv.includes("--production-mode");
if (productionMode && (process.env.STAGE2CD_PRODUCTION_ADMISSION_ENABLED ?? "").trim() !== "true") {
  refuse("production_mode_unapproved");
}
if (!productionMode && !process.argv.includes("--isolated-test-mode") && !process.argv.includes("--isolated-local")) {
  refuse("isolated_local_required");
}
const mode = productionMode ? "production" as const : "isolated" as const;

const approvalFile = arg("--approval-file");
const approvalSha256 = arg("--expected-approval-sha256");
const expectedCodeSha = arg("--code-sha").trim().toLowerCase();
const runId = arg("--run-id");
const actor = arg("--actor") || "pat.z@orosvc.com";
if (!approvalFile) refuse("approval_file_required");
if (!approvalSha256) refuse("approval_sha256_required");
if (!expectedCodeSha) refuse("approval_code_sha_required");
if (!runId) refuse("run_id_required");

const approvalBytes = readApprovalFileBytes(approvalFile);
if (!approvalBytes.ok) refuse(approvalBytes.reason);
const databaseUrl = (process.env[STAGE2CD_RECOVERY_DATABASE_URL_ENV] ?? "").trim();
if (!databaseUrl) refuse("database_url_required");

const prepared = prepareRecoveryConnect({
  approvalBytes: approvalBytes.bytes,
  approvalSha256,
  databaseUrl,
  mode,
  expectedCodeSha,
  expectedKind: STAGE2CD_SESSION_SEED_KIND,
});
if (!prepared.ok) refuse(prepared.reason);

const fixtures = await buildStage2cdSessionFixtures(runId);
const plan = planSha256ForSessionFixtures(fixtures);
if (prepared.approval.plan_sha256 !== plan) refuse("approval_plan_sha256_mismatch");
const expectedAnchor = (process.env.STAGE2CD_DEPLOYMENT_ANCHOR ?? "").trim();
if (!expectedAnchor || prepared.approval.deployment_anchor !== expectedAnchor) refuse("deployment_anchor_mismatch");
const manifest = prepared.raw as { fixtures?: Array<Record<string, string>>; run_id?: string };
if ((manifest.run_id ?? "").trim() !== runId) refuse("run_id_mismatch");
if (!Array.isArray(manifest.fixtures) || manifest.fixtures.length !== 2) refuse("approval_fixtures_required");
for (const business of ["emoro", "emporo"] as const) {
  const pin = runScopedSessionFixtureIdentity(runId, business);
  const row = manifest.fixtures.find((item) => item.invoice_number === pin.invoiceNumber);
  const built = fixtures.find((item) => item.invoiceNumber === pin.invoiceNumber);
  if (!row || !built) refuse("approval_fixture_not_pinned");
  if (row.business !== pin.business || row.job_id !== pin.jobId || row.notion_id !== pin.notionId) refuse("approval_fixture_identity_mismatch");
  if (row.tax_sha256 !== built.taxSha256 || row.companion_sha256 !== built.companionSha256) refuse("fixture_hash_mismatch");
}

const client = new pg.Client({
  connectionString: databaseUrl,
  statement_timeout: 30_000,
  ssl: undefined,
});
await client.connect();
const query: Query = attachQueryTransaction(
  async (text, params = []) => (await client.query(text, params)).rows as never[],
  async (fn) => withPgClientTransaction(client, fn),
);
try {
  const ready = await assertRecoveryDatabaseReady({
    query,
    approval: prepared.approval,
    mode,
    mappedEndpoint: endpointFromHostname(prepared.url.hostname),
  });
  if (!ready.ok) refuse(ready.reason);
  const result = await runControlledSessionSeed({
    query,
    authorized: true,
    runId,
    actor,
    approvalSha256: prepared.sha256,
    expectedPlanSha256: prepared.approval.plan_sha256,
    approvalBytes: approvalBytes.bytes,
    windowStart: prepared.approval.window_start,
    windowEnd: prepared.approval.window_end,
    codeSha: prepared.approval.code_sha,
    deploymentAnchor: prepared.approval.deployment_anchor,
  });
  const receipt = {
    ...result,
    fingerprints: ready.fingerprints,
    rowCounts: ready.counts,
    schemaFingerprint: ready.schemaFingerprint,
  };
  if (receiptContainsSecrets(receipt)) refuse("receipt_secret_leak");
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end().catch(() => undefined);
}
