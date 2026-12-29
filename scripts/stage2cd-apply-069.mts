/**
 * Reviewed single-transaction wrapper for migration 069.
 * Default-OFF. Isolated-local unless production admission is separately enabled.
 * This PR does not execute this script against Neon.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { STAGE2CD_RECOVERY_DATABASE_URL_ENV } from "@/lib/platform/gmail-production/recovery-connect";
import { PRODUCTION_SAFE_ENTRY_TARGET } from "@/lib/platform/gmail-production/production-safe-entry";

const MIGRATION_ID = "069_phase9b2_stage2cd_session_recovery.sql";
const EXPECTED_CHECKSUM = "8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a";

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, reason, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}

if (!process.argv.includes("--run")) {
  console.log(JSON.stringify({ ok: true, skipped: true, reason: "default_off", note: "UNAPPROVED — offline ready only" }, null, 2));
  process.exit(0);
}
if (process.argv.includes("--database-url")) refuse("argv_database_url_forbidden");
if (!process.argv.includes("--authorize-stage2cd-apply-069")) refuse("cli_authorization_required");
const productionMode = process.argv.includes("--production-mode");
if (productionMode && (process.env.STAGE2CD_PRODUCTION_ADMISSION_ENABLED ?? "").trim() !== "true") {
  refuse("production_mode_unapproved");
}
if (!productionMode && !process.argv.includes("--isolated-test-mode") && !process.argv.includes("--isolated-local")) {
  refuse("isolated_local_required");
}

const databaseUrl = (process.env[STAGE2CD_RECOVERY_DATABASE_URL_ENV] ?? "").trim();
if (!databaseUrl) refuse("database_url_required");
let parsed: URL;
try {
  parsed = new URL(databaseUrl);
} catch {
  refuse("database_url_invalid");
}
const host = parsed.hostname.trim().toLowerCase();
if (host.includes("br-dry-field-a79cq56f")) refuse("forbidden_endpoint_rejected");
if (!productionMode && host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
  refuse("local_postgres_required");
}
if (productionMode && !host.includes(PRODUCTION_SAFE_ENTRY_TARGET.endpoint)) {
  refuse("production_target_mismatch");
}

const sql = readFileSync(join(process.cwd(), "db/migrations", MIGRATION_ID));
const checksum = computeMigrationChecksum(sql);
if (checksum !== EXPECTED_CHECKSUM) refuse("migration_checksum_mismatch");

const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 60_000 });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SET LOCAL statement_timeout = '60s'");
  const ledger = await client.query<{ migration_id: string }>(
    `SELECT migration_id FROM platform.schema_migrations ORDER BY migration_id`,
  );
  const ids = ledger.rows.map((row) => row.migration_id);
  if (ids.includes(MIGRATION_ID)) {
    await client.query("ROLLBACK");
    refuse("migration_already_applied");
  }
  if (ids.length !== 7) {
    await client.query("ROLLBACK");
    refuse("migration_ledger_incomplete");
  }
  const present = await client.query<{ present: boolean }>(
    `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
  );
  if (present.rows[0]?.present === true) {
    await client.query("ROLLBACK");
    refuse("schema_069_already_present");
  }
  await client.query(sql.toString("utf8"));
  await client.query(
    `SELECT platform.register_schema_migration($1, $2, $3, $4)`,
    [MIGRATION_ID, checksum, "stage2cd-apply-069", "single-transaction 069 apply"],
  );
  const tables = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM unnest(ARRAY[
       'invoice_gmail_controlled_session','invoice_gmail_session_gate',
       'invoice_gmail_session_fixture','invoice_gmail_void_audit'
     ]) AS t(name)
     WHERE to_regclass('platform.' || t.name) IS NOT NULL`,
  );
  if (tables.rows[0]?.n !== "4") {
    await client.query("ROLLBACK");
    refuse("schema_069_incomplete");
  }
  const recorded = await client.query<{ checksum: string }>(
    `SELECT checksum FROM platform.schema_migrations WHERE migration_id = $1`,
    [MIGRATION_ID],
  );
  if (recorded.rows[0]?.checksum !== checksum) {
    await client.query("ROLLBACK");
    refuse("migration_ledger_incomplete");
  }
  await client.query("COMMIT");
  console.log(JSON.stringify({
    ok: true,
    migrationId: MIGRATION_ID,
    checksum,
    note: "UNAPPROVED — offline ready only. This PR does not apply 069 to Neon.",
  }, null, 2));
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  refuse(error instanceof Error ? error.message : "apply_069_failed");
} finally {
  await client.end().catch(() => undefined);
}
