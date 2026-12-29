/**
 * Reviewed single-transaction wrapper for migration 070.
 * Default-OFF. Requires an independently approved raw manifest before connect.
 * This PR does not execute this script against Neon.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { runGuardedMigrationApply } from "@/lib/platform/gmail-production/migration-apply";

if (!process.argv.includes("--run")) {
  console.log(JSON.stringify({ ok: true, skipped: true, reason: "default_off", note: "UNAPPROVED — offline ready only" }, null, 2));
  process.exit(0);
}

const result = await runGuardedMigrationApply({
  migration: "070",
  argv: process.argv,
  env: process.env,
  connect: async (url) => {
    const client = new pg.Client({ connectionString: url, statement_timeout: 60_000 });
    await client.connect();
    const query: Query = attachQueryTransaction(
      async (text, params = []) => (await client.query(text, params)).rows as never[],
      async (fn) => withPgClientTransaction(client, fn),
    );
    return {
      query,
      begin: async () => { await client.query("BEGIN"); },
      commit: async () => { await client.query("COMMIT"); },
      rollback: async () => { await client.query("ROLLBACK"); },
      end: async () => { await client.end(); },
    };
  },
});

if (!result.ok) {
  console.error(JSON.stringify({ ok: false, reason: result.reason, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}
console.log(JSON.stringify({
  ok: true,
  migrationId: result.migrationId,
  checksum: result.checksum,
  note: "UNAPPROVED — offline ready only. This PR does not apply 070 to Neon.",
}, null, 2));
