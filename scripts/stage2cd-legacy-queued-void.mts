/**
 * Controlled void for never-accepted synthetic queued outbox rows.
 * Default-OFF. Requires independent approval manifest. Never deletes rows,
 * never un-revokes gates, never sends email. Live execution HOLD.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { voidNeverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import {
  assertRecoveryDatabaseReady,
  endpointFromHostname,
  prepareRecoveryConnect,
  readApprovalFileBytes,
  STAGE2CD_LEGACY_VOID_KIND,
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
if (!process.argv.includes("--authorize-stage2cd-legacy-queued-void")) refuse("cli_authorization_required");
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
const outboxId = arg("--outbox-id");
const invoiceNumber = arg("--invoice-number");
const jobId = arg("--job-id");
const business = arg("--business");
const actor = arg("--actor") || "pat.z@orosvc.com";
if (!approvalFile) refuse("approval_file_required");
if (!approvalSha256) refuse("approval_sha256_required");
if (!expectedCodeSha) refuse("approval_code_sha_required");
if (!outboxId) refuse("outbox_id_required");
if (!invoiceNumber || !jobId || !business) refuse("void_identity_required");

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
  expectedKind: STAGE2CD_LEGACY_VOID_KIND,
});
if (!prepared.ok) refuse(prepared.reason);
const expectedAnchor = (process.env.STAGE2CD_DEPLOYMENT_ANCHOR ?? "").trim();
if (!expectedAnchor || prepared.approval.deployment_anchor !== expectedAnchor) refuse("deployment_anchor_mismatch");
const manifest = prepared.raw as { outbox_id?: string; invoice_number?: string; job_id?: string; business?: string };
if ((manifest.outbox_id ?? "").trim() !== outboxId) refuse("outbox_id_mismatch");
if ((manifest.invoice_number ?? "").trim() !== invoiceNumber) refuse("invoice_mismatch");
if ((manifest.job_id ?? "").trim() !== jobId) refuse("job_mismatch");
if ((manifest.business ?? "").trim() !== business) refuse("brand_mismatch");
const planSha256 = String((prepared.raw as { plan_sha256?: string }).plan_sha256 ?? "").trim().toLowerCase();
const expectedPlan = (await import("node:crypto")).createHash("sha256").update(`${outboxId}|${invoiceNumber}|${jobId}|${business}|oro`).digest("hex");
if (planSha256 !== expectedPlan) refuse("approval_plan_sha256_mismatch");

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
  const result = await voidNeverAcceptedQueuedOutbox({
    query,
    outboxId,
    actor,
    authorized: true,
    approvalSha256: prepared.sha256,
    windowStart: prepared.approval.window_start,
    windowEnd: prepared.approval.window_end,
    codeSha: prepared.approval.code_sha,
    deploymentAnchor: prepared.approval.deployment_anchor,
    invoiceNumber,
    jobId,
    business,
  });
  const receipt = { ...result, fingerprintsBefore: ready.fingerprints, rowCountsBefore: ready.counts };
  if (receiptContainsSecrets(receipt)) refuse("receipt_secret_leak");
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end().catch(() => undefined);
}
