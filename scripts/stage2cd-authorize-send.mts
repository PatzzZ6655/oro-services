/**
 * Independent D3 send authorization. Default-OFF.
 * Consumes a raw approval manifest. Never sends email.
 * Isolated-local remains the default. --production-mode requires both
 * STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED and STAGE2CD_PRODUCTION_ADMISSION_ENABLED.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { authorizeControlledSend, STAGE2CD_CONTROLLED_SEND_KIND } from "@/lib/platform/gmail-production/admission";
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
if ((process.env.STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED ?? "").trim() !== "true") refuse("controlled_send_auth_off");
if (!process.argv.includes("--authorize-stage2cd-controlled-send")) refuse("cli_authorization_required");
if (process.argv.includes("--database-url")) refuse("argv_database_url_forbidden");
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
if (!approvalFile || !approvalSha256 || !sessionId) refuse("approval_manifest_required");
if (!expectedCodeSha) refuse("approval_code_sha_required");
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
  expectedKind: STAGE2CD_CONTROLLED_SEND_KIND,
});
if (!prepared.ok) refuse(prepared.reason);
const expectedAnchor = (process.env.STAGE2CD_DEPLOYMENT_ANCHOR ?? "").trim();
if (!expectedAnchor || prepared.approval.deployment_anchor !== expectedAnchor) refuse("deployment_anchor_mismatch");

const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 30_000 });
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
  const { authorizeOwnerSend } = await import("@/lib/platform/gmail-production/owner-flow");
  const result = productionMode
    ? await authorizeOwnerSend({
      query,
      actor,
      templateRaw: Buffer.from(approvalBytes.bytes).toString("utf8"),
      approvalSha256,
      sessionId,
    })
    : await authorizeControlledSend({
      query,
      sessionId,
      actor,
      approvalBytes: approvalBytes.bytes,
      approvalSha256,
      env: process.env,
    });
  const receipt = { ...result, fingerprints: ready.fingerprints };
  if (receiptContainsSecrets(receipt)) refuse("receipt_secret_leak");
  console.log(JSON.stringify({ ...receipt, note: "UNAPPROVED — offline ready only" }, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end().catch(() => undefined);
}
