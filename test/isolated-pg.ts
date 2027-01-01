import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { Query } from "@/lib/jobs/queries";
import { attachPgPoolTransaction } from "@/lib/platform/invoices/query-transaction";

const { Client, Pool } = pg;

export function isolatedPgUrl(): string {
  return process.env.A2_TEST_DATABASE_URL?.trim()
    || "postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test";
}

export async function assertIsolatedPostgres(): Promise<void> {
  const client = new Client({ connectionString: isolatedPgUrl() });
  try {
    await client.connect();
    await client.query("SELECT 1");
  } catch (error) {
    throw new Error(`Isolated PostgreSQL is required for A2 tests and was not reachable: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export type IsolatedPg = {
  query: Query;
  pool: pg.Pool;
  schema: string;
  url: string;
  close: () => Promise<void>;
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

export async function openIsolatedPg(options: { lifecycle?: boolean; migrations?: string[] } = {}): Promise<IsolatedPg> {
  await assertIsolatedPostgres();
  const database = `a2_${randomUUID().replace(/-/g, "")}`;
  const admin = new Client({ connectionString: isolatedPgUrl() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  await admin.end();

  const dbUrl = isolatedPgUrl().replace(/\/[^/]+$/, `/${database}`);
  const pool = new Pool({ connectionString: dbUrl });
  pool.on("error", () => undefined);

  const bootstrap = new Client({ connectionString: dbUrl });
  const files = [
    "004_platform.sql",
    "006_platform_shadow_fields.sql",
    "025_platform_billing.sql",
    "027_native_job.sql",
    "020_platform_job_visits.sql",
    "029_departures.sql",
    "030_leaves.sql",
    "036_missed_step_alerts.sql",
  ];
  if (options.migrations) {
    files.push(...options.migrations);
  } else if (options.lifecycle !== false) {
    files.push(
      "056_email_outbox_invoice_lifecycle.sql",
      "063_schema_migration_ledger.sql",
      "064_invoice_lifecycle_backfill_audit.sql",
      "066_invoice_lifecycle_atomic_write.sql",
      "065_invoice_lifecycle_backfill.sql",
      "067_a9b2_gmail_anti_duplication.sql",
    );
  }
  try {
    await bootstrap.connect();
    for (const file of files) {
      await bootstrap.query(migrationSql(file));
    }
    await bootstrap.end();
  } catch (error) {
    // A missing fixture prerequisite must fail the test, not leave a socket
    // alive and keep the entire Actions test process waiting indefinitely.
    await bootstrap.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    const cleanup = new Client({ connectionString: isolatedPgUrl() });
    try {
      await cleanup.connect();
      // database is a freshly generated a2_<random hex> fixture, never a shared DB.
      await cleanup.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    } catch { /* Preserve original migration error. */ }
    finally { await cleanup.end().catch(() => undefined); }
    throw error;
  }

  const query: Query = attachPgPoolTransaction(async (text, params = []) => {
    try {
      const result = await pool.query(text, params);
      return result.rows as never[];
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code ?? "") : "";
      if (code !== "57P01") throw error;
      const result = await pool.query(text, params);
      return result.rows as never[];
    }
  }, pool);

  return {
    query,
    pool,
    schema: database,
    url: dbUrl,
    close: async () => {
      await pool.end();
      const cleanup = new Client({ connectionString: isolatedPgUrl() });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${database}`);
      } catch {
        await cleanup.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      }
      await cleanup.end();
    },
  };
}
