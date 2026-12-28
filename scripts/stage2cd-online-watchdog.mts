/**
 * Online auto-lockback watchdog CLI. Default OFF.
 * This PR keeps the CLI isolated-local only. Live cron activation is UNAPPROVED.
 * scripts/stage2-gate-watchdog.mts remains the local-only Stage 2A watchdog.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { runOnlineAutoLockbackWatchdog } from "@/lib/platform/gmail-production/watchdog";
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
    note: "UNAPPROVED — offline ready only. Online watchdog CLI does nothing unless --run is passed.",
  }, null, 2));
  process.exit(0);
}

if (!process.argv.includes("--isolated-local")) {
  console.error(JSON.stringify({ ok: false, reason: "isolated_local_required" }));
  process.exit(2);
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
  const result = await runOnlineAutoLockbackWatchdog({ query, enabled: true });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} finally {
  await client.end();
}
