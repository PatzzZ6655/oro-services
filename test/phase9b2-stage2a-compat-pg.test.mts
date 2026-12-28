import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { listFinalUnpaidInvoices } from "@/lib/platform/billing/invoice-doc";
import { neonDocList } from "@/lib/platform/cutover/source";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const TABLES = [
  "jobs",
  "invoices",
  "billing_docs",
  "invoice_lifecycle_review",
  "invoice_published_pdf",
  "invoice_send_attachment",
  "email_outbox",
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_gmail_send_gate",
  "billing_events",
] as const;

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function fingerprint(db: Awaited<ReturnType<typeof openIsolatedPg>>, table: string): Promise<string> {
  const exclude = table === "jobs"
    ? `WHERE notion_id NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`
    : table === "invoices"
      ? `WHERE invoice_number NOT IN ('TEST_INV_S901', 'TEST_INV_S902')`
      : table === "billing_docs"
        ? `WHERE coalesce(number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902')`
        : table === "invoice_lifecycle_review"
          ? `WHERE notion_id NOT IN ('stage2c-notion-s901', 'stage2c-notion-s902')`
          : table === "invoice_published_pdf"
            ? `WHERE invoice_number NOT IN ('TEST_INV_S901', 'TEST_INV_S902')`
            : table === "invoice_send_attachment"
              ? `WHERE store_key NOT IN (SELECT 'source:' || id::text FROM platform.billing_docs WHERE number IN ('TEST_INV_S901', 'TEST_INV_S902'))`
              : "";
  const rows = await db.query<{ fp: string }>(
    `SELECT md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY md5(to_jsonb(t)::text)), '')) AS fp
       FROM platform.${table} t ${exclude}`,
  );
  return rows[0]?.fp ?? "";
}

test("F43/F56 compatibility: 12 existing-table fingerprints stay identical after Stage 2C fixtures", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-real', 'emoro', 'Real job', 'has_contact', 'In Progress')`);
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-real-p', 'emporo', 'Real plumbing', 'has_contact', 'Complete')`);
    for (let i = 1; i <= 199; i += 1) {
      const business = i % 2 === 0 ? "emporo" : "emoro";
      const prefix = business === "emoro" ? "EMB_INV_" : "EMP_INV_";
      const number = `${prefix}${String(i).padStart(4, "0")}`;
      const notionId = `real-${i}`;
      const jobId = business === "emoro" ? "job-real" : "job-real-p";
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive, issue_date)
         VALUES ($1, $2, $3, $4, 'Sent (Final Tax Invoice)', 'Final', 100.00, 'issued', 'sent', false, '2026-10-01')`,
        [notionId, business, number, jobId],
      );
      await db.query(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', $1, $2, false, false, $3, '', $4, 'issued', 'final', false, 'compat', $3, '{"invoiceType":"final","paidAt":"","issueDate":"2026-10-01"}'::jsonb)`,
        [business, jobId, number, i],
      );
    }
    await db.query(
      `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
       VALUES ('invoice', 'emoro', 'job-real', true, false, 'TEST_INV_S001', '', 300, 'issued', 'final', false, 'compat', 'TEST_INV_S001', '{"invoiceType":"final","paidAt":""}'::jsonb)`,
    );

    const before = Object.fromEntries(await Promise.all(TABLES.map(async (table) => [table, await fingerprint(db, table)])));

    const fixtures = await buildStage2cFixtures();
    for (const fixture of fixtures) {
      await db.query(
        `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)`,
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

    const after = Object.fromEntries(await Promise.all(TABLES.map(async (table) => [table, await fingerprint(db, table)])));
    for (const table of TABLES) {
      assert.equal(after[table], before[table], table);
    }

    const listed = await neonDocList("invoice", "all", db.query);
    assert.equal(listed.some((row) => row.number === "TEST_INV_S901" || row.number === "TEST_INV_S902"), false);
    const unpaid = await listFinalUnpaidInvoices(db.query);
    assert.equal(unpaid.some((row) => row.number === "TEST_INV_S901" || row.number === "TEST_INV_S902"), false);
    const today = await db.query<{ id: string }>(
      `SELECT notion_id AS id FROM platform.jobs
        WHERE coalesce(notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`,
    );
    assert.equal(today.some((row) => row.id === "stage2c-synthetic-emoro" || row.id === "stage2c-synthetic-emporo"), false);
    const aftercare = await db.query<{ id: string }>(
      `SELECT notion_id AS id FROM platform.jobs j
        WHERE COALESCE(j.status, '') NOT IN ('Cancelled', 'Complete', 'Bad Debt', 'Refund', 'Combined', 'Draft')
          AND coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`,
    );
    assert.equal(aftercare.some((row) => row.id.startsWith("stage2c-synthetic")), false);
  } finally {
    await db.close();
  }
});
