/**
 * CLI-only Stage 2C synthetic fixture seeder.
 * No HTTP route. Default refuses to run. Never targets live Neon.
 */
import pg from "pg";
import { attachQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures, STAGE2C_FIXTURE_ALLOWLIST } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { STAGE2C_ORG_ID } from "@/lib/platform/invoices/synthetic-isolation";
import { assertExactDatabaseIdentity, assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, reason, wrote: false }));
  process.exit(2);
}

async function main(): Promise<void> {
  if (!flag("--authorize-stage2c-synthetic-seed")) refuse("cli_authorization_required");
  if (!flag("--isolated-local")) refuse("isolated_local_required");
  const orgId = arg("--org");
  const brand = arg("--brand");
  const databaseUrl = arg("--database-url") || process.env.A2_TEST_DATABASE_URL?.trim() || "";
  const expectedDb = arg("--expected-db") || arg("--database");
  if (orgId !== STAGE2C_ORG_ID) refuse("org_mismatch");
  if (brand !== "emoro" && brand !== "emporo" && brand !== "both") refuse("brand_mismatch");
  if (!databaseUrl) refuse("database_url_required");
  if (!expectedDb) refuse("expected_db_required");
  assertLocalDatabaseUrl(databaseUrl);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const query: Query = attachQueryTransaction(
    async (text, params = []) => (await client.query(text, params)).rows as never[],
    async (fn) => fn(query),
  );

  try {
    const identity = await query<{ current_database: string }>(`SELECT current_database()`);
    const dbName = identity[0]?.current_database ?? "";
    try {
      assertExactDatabaseIdentity(dbName, expectedDb);
    } catch {
      refuse("database_name_mismatch");
    }
    if (/neon|prod|production/i.test(dbName)) refuse("database_name_refused");

    await client.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    const fixtures = await buildStage2cFixtures();
    const selected = fixtures.filter((fixture) => brand === "both" || fixture.business === brand);
    const results = [];
    await client.query("BEGIN");
    try {
      for (const fixture of selected) {
        if (!(STAGE2C_FIXTURE_ALLOWLIST as readonly string[]).includes(fixture.invoiceNumber)) {
          throw new Error("invoice_number_not_allowlisted");
        }
        const existingJob = await client.query<{ notion_id: string; business: string; inactive: boolean | null }>(
          `SELECT notion_id, business, inactive FROM platform.jobs WHERE notion_id = $1`,
          [fixture.jobId],
        );
        const existingInvoice = await client.query<{ notion_id: string; inactive: boolean | null; business: string }>(
          `SELECT notion_id, inactive, business FROM platform.invoices WHERE invoice_number = $1`,
          [fixture.invoiceNumber],
        );
        const existingDoc = await client.query<{ id: string; is_test: unknown; job_id: string; business: string }>(
          `SELECT id::text AS id, is_test, job_id, business FROM platform.billing_docs WHERE number = $1`,
          [fixture.invoiceNumber],
        );
        if (existingJob.rows[0] && (existingJob.rows[0].business !== fixture.business || existingJob.rows[0].inactive !== true)) {
          throw new Error("job_conflict");
        }
        if (existingInvoice.rows.length === 1 && existingDoc.rows.length === 1 && existingDoc.rows[0]?.is_test === true && existingInvoice.rows[0]?.inactive === true
          && existingInvoice.rows[0]?.notion_id === fixture.notionId && existingDoc.rows[0]?.job_id === fixture.jobId) {
          results.push({
            invoiceNumber: fixture.invoiceNumber,
            idempotent: true,
            taxSha256: fixture.taxSha256,
            companionSha256: fixture.companionSha256,
          });
          continue;
        }
        if (existingInvoice.rows.length > 0 || existingDoc.rows.length > 0) throw new Error("invoice_number_already_exists");
        if (existingInvoice.rows.some((row) => row.inactive !== true)) throw new Error("real_record_collision");

        await client.query(
          `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
           VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)
           ON CONFLICT (notion_id) DO NOTHING`,
          [fixture.jobId, fixture.business, `STAGE2C SYNTHETIC ${fixture.invoiceNumber}`],
        );
        const jobCheck = await client.query<{ business: string; inactive: boolean | null }>(
          `SELECT business, inactive FROM platform.jobs WHERE notion_id = $1`,
          [fixture.jobId],
        );
        if (jobCheck.rows.length !== 1 || jobCheck.rows[0]?.business !== fixture.business || jobCheck.rows[0]?.inactive !== true) {
          throw new Error("job_conflict");
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO platform.billing_docs (
             kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
             make_hook_used, created_by, note, sections
           ) VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'stage2c-seeder', $3, '{}'::jsonb)
           RETURNING id::text AS id`,
          [fixture.business, fixture.jobId, fixture.invoiceNumber],
        );
        const invoiceId = inserted.rows[0]?.id;
        if (!invoiceId) throw new Error("billing_doc_insert_failed");
        await client.query(
          `INSERT INTO platform.invoices (
             notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive
           ) VALUES ($1, $2, $3, $4, 'Draft', 'general', 100.00, 'draft', 'not_sent', true)`,
          [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
        );
        await client.query(
          `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
           VALUES ($1, 'auto_mapped', 1, 'Draft')`,
          [fixture.notionId],
        );
        const published = await publishAuthoritativeInvoicePdfs({
          query,
          business: fixture.business,
          invoiceId,
          invoiceNumber: fixture.invoiceNumber,
          liveVersion: "1",
          taxPdf: fixture.taxPdf,
          companionPdf: fixture.companionPdf,
        });
        if (!published.ok) throw new Error(published.reason);
        results.push({
          invoiceNumber: fixture.invoiceNumber,
          idempotent: false,
          invoiceId,
          taxSha256: published.taxSha256,
          companionSha256: published.companionSha256,
        });
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
    console.log(JSON.stringify({ ok: true, wrote: results.some((row) => row.idempotent === false), results }, null, 2));
  } finally {
    await client.end();
  }
}

const invokedDirectly = process.argv[1]?.includes("seed-stage2c-synthetic-fixtures");
if (invokedDirectly) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : String(error), wrote: false }));
    process.exit(1);
  });
}
