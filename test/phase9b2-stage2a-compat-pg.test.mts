import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { listFinalUnpaidInvoices } from "@/lib/platform/billing/invoice-doc";
import { neonDocList } from "@/lib/platform/cutover/source";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

test("F43 compatibility: 199 real invoices stay isolated from Stage 2C synthetic fixtures", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-real', 'emoro', 'Real job', 'has_contact', 'In Progress')`);
    for (let i = 1; i <= 199; i += 1) {
      const number = `EMB_INV_${String(i).padStart(4, "0")}`;
      const notionId = `real-${i}`;
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive, issue_date)
         VALUES ($1, 'emoro', $2, 'job-real', 'Sent (Final Tax Invoice)', 'Final', 100.00, 'issued', 'sent', false, '2026-10-01')`,
        [notionId, number],
      );
      await db.query(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', 'emoro', 'job-real', false, false, $1, '', $2, 'issued', 'final', false, 'compat', $1, '{"invoiceType":"final","paidAt":"","issueDate":"2026-10-01"}'::jsonb)`,
        [number, i],
      );
    }

    const fixtures = await buildStage2cFixtures();
    for (const fixture of fixtures) {
      await db.query(
        `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1, $2, $3, 'has_contact', 'In Progress')`,
        [fixture.jobId, fixture.business, fixture.invoiceNumber],
      );
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'final', false, 'stage2c', $3, '{"invoiceType":"final","paidAt":""}'::jsonb)
         RETURNING id::text AS id`,
        [fixture.business, fixture.jobId, fixture.invoiceNumber],
      );
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
         VALUES ($1, $2, $3, $4, 'Draft', 'final', 100.00, 'draft', 'not_sent', true)`,
        [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
      );
      await publishAuthoritativeInvoicePdfs({
        query: db.query,
        business: fixture.business,
        invoiceId: inserted[0]!.id,
        invoiceNumber: fixture.invoiceNumber,
        liveVersion: "1",
        taxPdf: fixture.taxPdf,
        companionPdf: fixture.companionPdf,
      });
    }

    const realCount = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoices WHERE invoice_number LIKE 'EMB_INV_%' AND inactive = false`);
    assert.equal(realCount[0]?.n, "199");
    const listed = await neonDocList("invoice", "emoro", db.query);
    assert.equal(listed.some((row) => row.number === "TEST_INV_S901" || row.number === "TEST_INV_S902"), false);
    assert.equal(listed.filter((row) => /^EMB_INV_/.test(row.number)).length, 199);
    const unpaid = await listFinalUnpaidInvoices(db.query);
    assert.equal(unpaid.some((row) => row.number === "TEST_INV_S901" || row.number === "TEST_INV_S902"), false);
    const numbers = await db.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM platform.invoices WHERE business = 'emoro' AND coalesce(inactive, false) = false AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`,
    );
    assert.equal(numbers.some((row) => row.invoice_number.startsWith("TEST_INV_S")), false);
    const unchanged = await db.query<{ invoice_number: string; inactive: boolean; status: string }>(
      `SELECT invoice_number, inactive, status FROM platform.invoices WHERE invoice_number = 'EMB_INV_0199'`,
    );
    assert.equal(unchanged[0]?.inactive, false);
    assert.equal(unchanged[0]?.status, "Sent (Final Tax Invoice)");
  } finally {
    await db.close();
  }
});
