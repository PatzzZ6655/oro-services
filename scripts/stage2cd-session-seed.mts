/**
 * New controlled synthetic session seeder. Default-OFF. CLI-only.
 * Isolated from TEST_INV_S901/S902. Never sends email. Live execution HOLD.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { planSha256ForSessionFixtures, runControlledSessionSeed } from "@/lib/platform/gmail-production/session-recovery";
import { assertExactDatabaseIdentity, assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";
import { createHash } from "node:crypto";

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
if (!process.argv.includes("--isolated-local")) refuse("isolated_local_required");

const databaseUrl = process.env.STAGE2CD_RECOVERY_DATABASE_URL?.trim() || process.env.A2_TEST_DATABASE_URL?.trim() || "";
if (!databaseUrl) refuse("database_url_required");
assertLocalDatabaseUrl(databaseUrl);
const expectedDb = arg("--expected-db");
const runId = arg("--run-id");
const actor = arg("--actor") || "pat.z@orosvc.com";
const approvalSha256 = arg("--expected-approval-sha256") || createHash("sha256").update(`stage2cd-session:${runId}`).digest("hex");
if (!expectedDb) refuse("expected_db_required");
if (!runId) refuse("run_id_required");

const fixtures = await buildStage2cdSessionFixtures();
const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 15_000 });
await client.connect();
const query: Query = attachQueryTransaction(
  async (text, params = []) => (await client.query(text, params)).rows as never[],
  async (fn) => withPgClientTransaction(client, fn),
);
try {
  const identity = await query<{ current_database: string }>(`SELECT current_database()`);
  assertExactDatabaseIdentity(identity[0]?.current_database ?? "", expectedDb);
  const result = await runControlledSessionSeed({
    query,
    authorized: true,
    runId,
    actor,
    approvalSha256,
    expectedPlanSha256: planSha256ForSessionFixtures(fixtures),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end().catch(() => undefined);
}
