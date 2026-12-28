/**
 * CLI-only Stage 2C synthetic fixture seeder.
 * No HTTP route. Default refuses to run. Never targets live Neon.
 */
import pg from "pg";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures, STAGE2C_FIXTURE_ALLOWLIST } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { STAGE2C_ORG_ID } from "@/lib/platform/invoices/synthetic-isolation";

const FORBIDDEN_HOST_MARKERS = [
  "neon.tech",
  "neon.database",
  "br-dry-field-a79cq56f",
  "amazonaws.com",
  "vercel",
];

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
  const expectedDb = arg("--database");
  if (orgId !== STAGE2C_ORG_ID) refuse("org_mismatch");
  if (brand !== "emoro" && brand !== "emporo" && brand !== "both") refuse("brand_mismatch");
  if (!databaseUrl) refuse("database_url_required");
  const lowered = databaseUrl.toLowerCase();
  if (FORBIDDEN_HOST_MARKERS.some((marker) => lowered.includes(marker))) refuse("live_or_remote_database_refused");
  if (!/127\.0\.0\.1|localhost/.test(lowered)) refuse("local_postgres_required");

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const query: Query = attachQueryTransaction(
    async (text, params = []) => (await client.query(text, params)).rows as never[],
    async (fn) => withPgClientTransaction(client, fn),
  );

  try {
    const identity = await query<{ current_database: string }>(`SELECT current_database()`);
    const dbName = identity[0]?.current_database ?? "";
    if (expectedDb && dbName !== expectedDb) refuse("database_name_mismatch");
    if (/neon|prod|production/i.test(dbName)) refuse("database_name_refused");

    const fixtures = await buildStage2cFixtures();
    const selected = fixtures.filter((fixture) => brand === "both" || fixture.business === brand);
    const results = [];
    for (const fixture of selected) {
      if (!(STAGE2C_FIXTURE_ALLOWLIST as readonly string[]).includes(fixture.invoiceNumber)) {
        refuse("invoice_number_not_allowlisted");
      }
      const existingInvoice = await query<{ notion_id: string }>(
        `SELECT notion_id FROM platform.invoices WHERE invoice_number = $1`,
        [fixture.invoiceNumber],
      );
      const existingDoc = await query<{ id: string; is_test: unknown }>(
        `SELECT id::text AS id, is_test FROM platform.billing_docs WHERE number = $1`,
        [fixture.invoiceNumber],
      );
      const realCollision = await query<{ invoice_number: string }>(
        `SELECT invoice_number FROM platform.invoices
          WHERE invoice_number = $1 AND coalesce(inactive, false) = false`,
        [fixture.invoiceNumber],
      );
      if (realCollision.length > 0) refuse("real_record_collision");
      if (existingInvoice.length === 1 && existingDoc.length === 1 && existingDoc[0]?.is_test === true) {
        results.push({
          invoiceNumber: fixture.invoiceNumber,
          idempotent: true,
          taxSha256: fixture.taxSha256,
          companionSha256: fixture.companionSha256,
        });
        continue;
      }
      if (existingInvoice.length > 0 || existingDoc.length > 0) refuse("invoice_number_already_exists");

      try {
        await client.query(
          `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status)
           VALUES ($1, $2, $3, 'has_contact', 'In Progress')
           ON CONFLICT (notion_id) DO NOTHING`,
          [fixture.jobId, fixture.business, `STAGE2C SYNTHETIC ${fixture.invoiceNumber}`],
        );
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
      } catch (error) {
        throw error;
      }
    }
    console.log(JSON.stringify({ ok: true, wrote: results.some((row) => row.idempotent === false), results }, null, 2));
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : String(error), wrote: false }));
  process.exit(1);
});
