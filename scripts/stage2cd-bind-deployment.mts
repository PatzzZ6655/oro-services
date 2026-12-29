/**
 * Independent deployment confirmation. Default-OFF.
 * Binds the NEW READY Vercel deployment ID into the session and DB.
 * Rejects the previous READY deployment ID. Never sends email.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { bindSessionDeployment, STAGE2CD_DEPLOYMENT_BIND_KIND } from "@/lib/platform/gmail-production/admission";
import {
  assertRecoveryDatabaseReady,
  endpointFromHostname,
  prepareRecoveryConnect,
  readApprovalFileBytes,
  STAGE2CD_RECOVERY_DATABASE_URL_ENV,
} from "@/lib/platform/gmail-production/recovery-connect";
import { receiptContainsSecrets } from "@/lib/platform/gmail-production/production-safe-entry";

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
if (!process.argv.includes("--authorize-stage2cd-bind-deployment")) refuse("cli_authorization_required");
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
const sessionId = arg("--session-id");
const actor = arg("--actor") || "pat.z@orosvc.com";
if (!approvalFile) refuse("approval_file_required");
if (!approvalSha256) refuse("approval_sha256_required");
if (!expectedCodeSha) refuse("approval_code_sha_required");
if (!sessionId) refuse("session_required");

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
  expectedKind: STAGE2CD_DEPLOYMENT_BIND_KIND,
});
if (!prepared.ok) refuse(prepared.reason);
const expectedAnchor = (process.env.STAGE2CD_DEPLOYMENT_ANCHOR ?? "").trim();
if (!expectedAnchor || prepared.approval.deployment_anchor !== expectedAnchor) refuse("deployment_anchor_mismatch");
const manifest = prepared.raw as {
  session_id?: string;
  run_id?: string;
  deployment_id?: string;
  previous_deployment_id?: string;
};
if ((manifest.session_id ?? "").trim() !== sessionId) refuse("session_id_mismatch");
const runId = arg("--run-id") || (manifest.run_id ?? "").trim();
if (!runId || (manifest.run_id ?? "").trim() !== runId) refuse("run_id_mismatch");
const deploymentId = (manifest.deployment_id ?? "").trim();
const previousDeploymentId = (manifest.previous_deployment_id ?? "").trim();
if (!deploymentId || !previousDeploymentId) refuse("deployment_id_required");
if (deploymentId === previousDeploymentId) refuse("stale_deployment_id_rejected");

const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 30_000, ssl: undefined });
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
  const result = await bindSessionDeployment({
    query,
    sessionId,
    runId,
    deploymentId,
    previousDeploymentId,
    actor,
    approvalSha256: prepared.sha256,
    codeSha: prepared.approval.code_sha,
    deploymentAnchor: prepared.approval.deployment_anchor,
    windowStart: prepared.approval.window_start,
    windowEnd: prepared.approval.window_end,
    mode,
  });
  const receipt = { ...result, deploymentId, previousDeploymentId, fingerprints: ready.fingerprints };
  if (receiptContainsSecrets(receipt)) refuse("receipt_secret_leak");
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end().catch(() => undefined);
}
