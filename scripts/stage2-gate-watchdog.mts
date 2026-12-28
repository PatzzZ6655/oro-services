/**
 * Independent Stage 2 gate watchdog. Default OFF. Zero live config.
 * Pass --run plus a local isolated database URL to lock expired open gates.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { runStage2GateWatchdog } from "@/lib/platform/gmail-production/send-window";
import { assertExactDatabaseIdentity, assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

const run = process.argv.includes("--run");
if (!run) {
  console.log(JSON.stringify({
    ok: true,
    skipped: true,
    reason: "default_off",
    note: "UNAPPROVED — offline ready only. Watchdog does nothing unless --run is passed.",
  }, null, 2));
  process.exit(0);
}

const databaseUrl = arg("--database-url") || process.env.A2_TEST_DATABASE_URL?.trim() || "";
if (!databaseUrl) {
  console.error(JSON.stringify({ ok: false, reason: "database_url_required" }));
  process.exit(2);
}
try {
  assertLocalDatabaseUrl(databaseUrl);
} catch (error) {
  console.error(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : "database_url_invalid" }));
  process.exit(2);
}
const expectedDb = arg("--expected-db");
if (!expectedDb) {
  console.error(JSON.stringify({ ok: false, reason: "expected_db_required" }));
  process.exit(2);
}

const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
const query: Query = attachQueryTransaction(
  async (text, params = []) => (await client.query(text, params)).rows as never[],
  async (fn) => withPgClientTransaction(client, fn),
);
try {
  const identity = await query<{ current_database: string }>(`SELECT current_database()`);
  assertExactDatabaseIdentity(identity[0]?.current_database ?? "", expectedDb);
  const result = await runStage2GateWatchdog({ query, enabled: true });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end();
}
