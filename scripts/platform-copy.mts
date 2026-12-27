/**
 * Read-only Notion copy onto a Neon test branch.
 *
 *   PLATFORM_DATABASE_URL=postgres://… NOTION_TOKEN=… \
 *     node --experimental-strip-types --import ./test/register.mjs scripts/platform-copy.mts
 *
 * Optional: --business emoro   or   --business emporo
 * Rollback: delete that Neon branch. This does not change production or Notion.
 */
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import type { Query } from "@/lib/jobs/queries";
import { copyPlatform } from "@/lib/platform/copy";
import { attachPgPoolTransaction } from "@/lib/platform/invoices/query-transaction";
import { assertCopyTarget } from "@/lib/platform/guard";

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "The copy failed.";
  if (/postgres:\/\/|password|secret|PLATFORM_DATABASE_URL/i.test(message)) return "The test database could not be reached.";
  return message;
}

const businessFlag = process.argv.indexOf("--business");
const requested = businessFlag === -1 ? undefined : process.argv[businessFlag + 1];
if (requested !== undefined && !isBusiness(requested)) {
  console.error("Use --business emoro or --business emporo.");
  process.exit(1);
}

const target = process.env.PLATFORM_DATABASE_URL ?? "";
try {
  assertCopyTarget(target, process.env.DATABASE_URL ?? "");
} catch (error) {
  console.error(safeMessage(error));
  process.exit(1);
}
const token = process.env.NOTION_TOKEN?.trim() ?? "";
if (!token) {
  console.error("NOTION_TOKEN is not set.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseConnectionString(target), max: 1 });
const query: Query = attachPgPoolTransaction(async (text, params = []) => (await pool.query(text, params)).rows as never[], pool);

try {
  const { text, report } = await copyPlatform({
    query,
    token,
    businesses: requested ? [requested as Business] : undefined,
  });
  console.log(text);
  process.exitCode = report.mismatchCount === 0 ? 0 : 2;
} catch (error) {
  console.error(safeMessage(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
