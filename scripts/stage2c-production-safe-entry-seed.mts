/**
 * CLI-only Production Safe-Entry Seeder. Zero HTTP write route.
 * Default-OFF. UNAPPROVED — offline ready only. Never sends email.
 * Local Stage 2C seeder remains scripts/seed-stage2c-synthetic-fixtures.mts.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { runProductionSafeEntrySeed } from "@/lib/platform/gmail-production/production-safe-entry";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, reason, wrote: false, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}

async function main(): Promise<void> {
  if (!flag("--authorize-stage2c-production-safe-entry")) refuse("cli_authorization_required");
  const approvalFile = arg("--approval-file");
  const approvalSha256 = arg("--approval-sha256");
  const databaseUrl = arg("--database-url");
  if (!approvalFile) refuse("approval_file_required");
  if (!approvalSha256) refuse("approval_sha256_required");
  if (!databaseUrl) refuse("database_url_required");
  if (databaseUrl.toLowerCase().includes("br-dry-field-a79cq56f")) refuse("forbidden_branch_rejected");

  let approvalBytes: Buffer;
  try {
    approvalBytes = readFileSync(approvalFile);
  } catch {
    refuse("approval_file_unreadable");
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const query: Query = attachQueryTransaction(
    async (text, params = []) => (await client.query(text, params)).rows as never[],
    async (fn) => withPgClientTransaction(client, fn),
  );
  try {
    const receipt = await runProductionSafeEntrySeed({
      query,
      approvalBytes,
      approvalSha256,
      authorized: true,
    });
    const output = JSON.stringify(receipt, null, 2);
    if (/postgres(?:ql)?:\/\/|password=/i.test(output)) {
      refuse("receipt_secret_leak");
    }
    console.log(output);
    process.exit(receipt.ok ? 0 : 1);
  } finally {
    await client.end();
  }
}

const invokedDirectly = process.argv[1]?.includes("stage2c-production-safe-entry-seed");
if (invokedDirectly) {
  main().catch((error) => {
    const reason = error instanceof Error ? error.message : "seed_failed";
    const safe = /postgres(?:ql)?:\/\/|password/i.test(reason) ? "seed_failed" : reason;
    console.error(JSON.stringify({ ok: false, reason: safe, wrote: false }));
    process.exit(1);
  });
}
