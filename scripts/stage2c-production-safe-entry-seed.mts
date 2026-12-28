/**
 * CLI-only Production Safe-Entry Seeder. Zero HTTP write route.
 * Default-OFF. UNAPPROVED — offline ready only. Never sends email.
 * Database URL is read only from STAGE2_SAFE_ENTRY_DATABASE_URL.
 * Local Stage 2C seeder remains scripts/seed-stage2c-synthetic-fixtures.mts.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import {
  closedSafeEntryReason,
  endpointFromHostname,
  inspectExecutingCodeTree,
  prepareSafeEntryConnect,
  productionSafeEntryPgSsl,
  receiptContainsSecrets,
  runProductionSafeEntrySeed,
  sha256Equal,
  sha256Hex,
  STAGE2_SAFE_ENTRY_DATABASE_URL_ENV,
} from "@/lib/platform/gmail-production/production-safe-entry";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, status: "rejected", reason, wrote: false, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}

async function main(): Promise<void> {
  if (process.argv.includes("--database-url")) refuse("argv_database_url_forbidden");
  if (!flag("--authorize-stage2c-production-safe-entry")) refuse("cli_authorization_required");
  const isolated = flag("--isolated-test-mode");
  const production = flag("--production-mode");
  if (isolated === production) refuse(isolated ? "production_mode_required" : "isolated_test_mode_required");
  const mode = isolated ? "isolated" as const : "production" as const;
  const approvalFile = arg("--approval-file");
  const approvalSha256 = arg("--expected-approval-sha256") || arg("--approval-sha256");
  const databaseUrl = (process.env[STAGE2_SAFE_ENTRY_DATABASE_URL_ENV] ?? "").trim();
  const expectedCodeSha = arg("--code-sha").trim().toLowerCase();
  if (!approvalFile) refuse("approval_file_required");
  if (!approvalSha256) refuse("approval_sha256_required");
  if (!databaseUrl) refuse("database_url_required");
  if (!expectedCodeSha) refuse("approval_code_sha_required");
  if (mode === "production" && (process.env.STAGE2_SAFE_ENTRY_CODE_SHA || process.env.VERCEL_GIT_COMMIT_SHA || process.env.STAGE2_SAFE_ENTRY_TREE_SHA)) {
    const tree = inspectExecutingCodeTree({ mode });
    if (!tree.ok) refuse(tree.reason);
    const envSha = (
      process.env.VERCEL_GIT_COMMIT_SHA
      || process.env.STAGE2_SAFE_ENTRY_TREE_SHA
      || process.env.STAGE2_SAFE_ENTRY_CODE_SHA
      || ""
    ).trim().toLowerCase();
    if (envSha && envSha !== tree.sha) refuse("env_code_sha_spoof_rejected");
  }

  let approvalBytes: Buffer;
  try {
    approvalBytes = readFileSync(approvalFile);
  } catch {
    refuse("approval_file_unreadable");
  }

  const rawSha256 = sha256Hex(approvalBytes);
  if (!sha256Equal(rawSha256, approvalSha256)) refuse("approval_sha256_mismatch");
  const tree = inspectExecutingCodeTree({ mode });
  if (!tree.ok) refuse(tree.reason);

  const prepared = prepareSafeEntryConnect({
    approvalBytes,
    approvalSha256,
    databaseUrl,
    mode,
    expectedCodeSha,
  });
  if (!prepared.ok) refuse(prepared.reason);

  const client = new pg.Client({
    connectionString: databaseUrl,
    statement_timeout: 30_000,
    ssl: mode === "production" ? productionSafeEntryPgSsl() : undefined,
  });
  const cleanup = async () => {
    await client.end().catch(() => undefined);
  };
  process.once("SIGTERM", () => { void cleanup(); });
  process.once("SIGINT", () => { void cleanup(); });
  try {
    await client.connect();
    const query: Query = attachQueryTransaction(
      async (text, params = []) => (await client.query(text, params)).rows as never[],
      async (fn) => withPgClientTransaction(client, fn),
    );
    const receipt = await runProductionSafeEntrySeed({
      query,
      approvalBytes,
      approvalSha256,
      authorized: true,
      mode,
      expectedCodeSha,
      mappedEndpoint: endpointFromHostname(prepared.url.hostname),
    });
    if (receiptContainsSecrets(receipt)) refuse("receipt_secret_leak");
    const output = JSON.stringify(receipt, null, 2);
    if (/postgres(?:ql)?:\/\/|password=/i.test(output)) refuse("receipt_secret_leak");
    console.log(output);
    process.exit(receipt.status === "unknown" ? 3 : receipt.ok ? 0 : 1);
  } finally {
    await cleanup();
  }
}

const invokedDirectly = process.argv[1]?.includes("stage2c-production-safe-entry-seed");
if (invokedDirectly) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, status: "rejected", reason: closedSafeEntryReason(error), wrote: false }));
    process.exit(1);
  });
}
