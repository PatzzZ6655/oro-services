/**
 * Online auto-lockback watchdog CLI. Default OFF.
 * Database URL is read only from STAGE2_WATCHDOG_DATABASE_URL.
 * This PR keeps the CLI isolated-local only. Live cron activation is UNAPPROVED.
 * `--backup-close-only` is independent of INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED
 * and can only lock both brands. Regular ticks stay default-OFF without `--run`.
 * scripts/stage2-gate-watchdog.mts remains the local-only Stage 2A watchdog.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { runBackupCloseOnlyLockback, runOnlineAutoLockbackWatchdog } from "@/lib/platform/gmail-production/watchdog";
import { closedSafeEntryReason } from "@/lib/platform/gmail-production/production-safe-entry";
import { assertExactDatabaseIdentity, assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";

export const STAGE2_WATCHDOG_DATABASE_URL_ENV = "STAGE2_WATCHDOG_DATABASE_URL";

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

if (process.argv.includes("--database-url")) {
  console.error(JSON.stringify({ ok: false, reason: "argv_database_url_forbidden" }));
  process.exit(2);
}

if (!process.argv.includes("--isolated-local")) {
  console.error(JSON.stringify({ ok: false, reason: "isolated_local_required" }));
  process.exit(2);
}

const databaseUrl = process.env[STAGE2_WATCHDOG_DATABASE_URL_ENV]?.trim() || process.env.A2_TEST_DATABASE_URL?.trim() || "";
if (!databaseUrl) {
  console.error(JSON.stringify({ ok: false, reason: "database_url_required" }));
  process.exit(2);
}
try {
  assertLocalDatabaseUrl(databaseUrl);
} catch (error) {
  console.error(JSON.stringify({ ok: false, reason: closedSafeEntryReason(error) === "seed_failed" ? "database_url_invalid" : closedSafeEntryReason(error) }));
  process.exit(2);
}
const expectedDb = arg("--expected-db");
if (!expectedDb) {
  console.error(JSON.stringify({ ok: false, reason: "expected_db_required" }));
  process.exit(2);
}

const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 15_000 });
await client.connect();
const query: Query = attachQueryTransaction(
  async (text, params = []) => (await client.query(text, params)).rows as never[],
  async (fn) => withPgClientTransaction(client, fn),
);
try {
  const identity = await query<{ current_database: string }>(`SELECT current_database()`);
  assertExactDatabaseIdentity(identity[0]?.current_database ?? "", expectedDb);
  const backupCloseOnly = process.argv.includes("--backup-close-only");
  const result = backupCloseOnly
    ? await runBackupCloseOnlyLockback({ query, enabled: true, updatedBy: "stage2-cli-backup-close-only" })
    : await runOnlineAutoLockbackWatchdog({ query, enabled: true });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  console.error(JSON.stringify({ ok: false, reason: closedSafeEntryReason(error) }));
  process.exit(1);
} finally {
  await client.end().catch(() => undefined);
}
