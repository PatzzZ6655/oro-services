import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { openIsolatedPg } from "./isolated-pg";
import { listFinalUnpaidInvoices } from "@/lib/platform/billing/invoice-doc";
import {
  isStage2cdSessionSyntheticJobId,
  isStage2cdSessionSyntheticNumber,
  runScopedSessionFixtureIdentity,
  SQL_BILLING_DOC_EXCLUDE_STAGE2C,
  SQL_INVOICE_EXCLUDE_STAGE2C,
  SQL_INVOICE_PRODUCTION_VISIBLE,
  SQL_JOB_EXCLUDE_STAGE2C_J,
  SQL_SESSION_INVOICE_NUMBER,
  SQL_SESSION_JOB_ID,
} from "@/lib/platform/invoices/synthetic-isolation";
import { countRealProductionRows, fingerprintProductionTables } from "@/lib/platform/gmail-production/production-safe-entry";
import { leftoverNeverAcceptedQueuedSynthetic } from "@/lib/platform/gmail-production/legacy-queued-void";

const REAL_EMORO_JOB = "job-emoro-real-1";
const REAL_EMPORO_JOB = "job-emporo-real-1";
const NOTE_JOB = "stage2cd-customer-note-emoro";

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openReadyPg() {
  const db = await openIsolatedPg({ lifecycle: true });
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  await db.query(`ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

test("anchored predicates reject wildcard lookalikes and keep JS aligned", () => {
  assert.equal(isStage2cdSessionSyntheticNumber("TEST_INV_R12A"), false);
  assert.equal(isStage2cdSessionSyntheticNumber("TESTxINVxR1ABC"), false);
  assert.equal(isStage2cdSessionSyntheticJobId("stage2cd-customer-note-emoro"), false);
  assert.equal(isStage2cdSessionSyntheticNumber("TEST_INV_R1000011"), true);
  assert.match(SQL_INVOICE_PRODUCTION_VISIBLE, /\^TEST_INV_R\[0-9\]\+\$/);
  assert.match(SQL_JOB_EXCLUDE_STAGE2C_J, /\^stage2cd-\[A-Za-z0-9\]\+-\(emoro\|emporo\)\$/);
  assert.doesNotMatch(SQL_INVOICE_PRODUCTION_VISIBLE, /LIKE 'TEST_INV_R/);
  assert.doesNotMatch(SQL_JOB_EXCLUDE_STAGE2C_J, /LIKE 'stage2cd-/);
  assert.equal(SQL_SESSION_INVOICE_NUMBER, "^TEST_INV_R[0-9]+$");
  assert.equal(SQL_SESSION_JOB_ID, "^stage2cd-[A-Za-z0-9]+-(emoro|emporo)$");
});

test("real PostgreSQL keeps lookalike invoices and jobs visible and fingerprints them", async () => {
  const db = await openReadyPg();
  try {
    const emoro = runScopedSessionFixtureIdentity("filter-visibility-run", "emoro");
    const emporo = runScopedSessionFixtureIdentity("filter-visibility-run", "emporo");
    await db.query(
      `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
       VALUES
         ($1, 'emoro', 'real emoro', 'has_contact', 'In Progress', false),
         ($2, 'emporo', 'real emporo', 'has_contact', 'In Progress', false),
         ($3, 'emoro', 'lookalike job', 'has_contact', 'In Progress', false),
         ('stage2c-synthetic-emoro', 'emoro', 'synthetic', 'has_contact', 'Cancelled', true),
         ('stage2c-synthetic-emporo', 'emporo', 'synthetic', 'has_contact', 'Cancelled', true),
         ($4, 'emoro', 'session emoro', 'has_contact', 'Cancelled', true),
         ($5, 'emporo', 'session emporo', 'has_contact', 'Cancelled', true)`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, NOTE_JOB, emoro.jobId, emporo.jobId],
    );
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date, inactive)
       VALUES
         ('inv-emb', 'emoro', 'EMB_INV_0199', $1, 'Sent', 'Final', '2026-10-01', false),
         ('inv-emp', 'emporo', 'EMP_INV_0201', $2, 'Sent', 'Final', '2026-10-01', false),
         ('inv-r12a', 'emoro', 'TEST_INV_R12A', $1, 'Sent', 'Final', '2026-10-01', false),
         ('inv-wild', 'emoro', 'TESTxINVxR1ABC', $1, 'Sent', 'Final', '2026-10-01', false),
         ('inv-empty', 'emoro', '', $1, 'Sent', 'Final', '2026-10-01', false),
         ('stage2c-notion-s901', 'emoro', 'TEST_INV_S901', 'stage2c-synthetic-emoro', 'Draft', 'general', '2026-10-01', true),
         ('stage2c-notion-s902', 'emporo', 'TEST_INV_S902', 'stage2c-synthetic-emporo', 'Draft', 'general', '2026-10-01', true),
         ($3, 'emoro', $4, $5, 'Draft', 'general', '2026-10-01', true),
         ($6, 'emporo', $7, $8, 'Draft', 'general', '2026-10-01', true)`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, emoro.notionId, emoro.invoiceNumber, emoro.jobId, emporo.notionId, emporo.invoiceNumber, emporo.jobId],
    );
    await db.query(
      `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, is_test, sections)
       VALUES
         ('11111111-1111-4111-8111-111111111111', 'emoro', $1, 'invoice', 'EMB_INV_0199', 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('22222222-2222-4222-8222-222222222222', 'emporo', $2, 'invoice', 'EMP_INV_0201', 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('33333333-3333-4333-8333-333333333333', 'emoro', $1, 'invoice', 'TEST_INV_R12A', 'final', 2, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('44444444-4444-4444-8444-444444444444', 'emoro', $1, 'invoice', 'TESTxINVxR1ABC', 'final', 3, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('55555555-5555-4555-8555-555555555555', 'emoro', $1, 'invoice', NULL, 'final', 4, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('66666666-6666-4666-8666-666666666666', 'emoro', 'stage2c-synthetic-emoro', 'invoice', 'TEST_INV_S901', 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('77777777-7777-4777-8777-777777777777', 'emporo', 'stage2c-synthetic-emporo', 'invoice', 'TEST_INV_S902', 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('88888888-8888-4888-8888-888888888888', 'emoro', $3, 'invoice', $4, 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('99999999-9999-4999-8999-999999999999', 'emporo', $5, 'invoice', $6, 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb)`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, emoro.jobId, emoro.invoiceNumber, emporo.jobId, emporo.invoiceNumber],
    );

    const unpaid = (await listFinalUnpaidInvoices(db.query)).map((row) => row.number);
    for (const number of ["EMB_INV_0199", "EMP_INV_0201", "TEST_INV_R12A", "TESTxINVxR1ABC"]) {
      assert.equal(unpaid.includes(number), true, number);
    }
    assert.equal(unpaid.includes("TEST_INV_S901"), false);
    assert.equal(unpaid.includes(emoro.invoiceNumber), false);

    const visibleInvoices = (await db.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM platform.invoices WHERE ${SQL_INVOICE_PRODUCTION_VISIBLE} AND ${SQL_INVOICE_EXCLUDE_STAGE2C}`,
    )).map((row) => row.invoice_number);
    for (const number of ["EMB_INV_0199", "EMP_INV_0201", "TEST_INV_R12A", "TESTxINVxR1ABC", ""]) {
      assert.equal(visibleInvoices.includes(number), true, number);
    }
    assert.equal(visibleInvoices.includes("TEST_INV_S901"), false);
    assert.equal(visibleInvoices.includes(emoro.invoiceNumber), false);
    assert.equal(visibleInvoices.includes(emporo.invoiceNumber), false);

    const visibleDocs = (await db.query<{ number: string | null }>(
      `SELECT d.number FROM platform.billing_docs d WHERE ${SQL_BILLING_DOC_EXCLUDE_STAGE2C}`,
    )).map((row) => row.number);
    for (const number of ["EMB_INV_0199", "EMP_INV_0201", "TEST_INV_R12A", "TESTxINVxR1ABC", null]) {
      assert.equal(visibleDocs.includes(number), true, String(number));
    }
    assert.equal(visibleDocs.includes("TEST_INV_S901"), false);
    assert.equal(visibleDocs.includes(emoro.invoiceNumber), false);

    const visibleJobs = (await db.query<{ notion_id: string }>(
      `SELECT j.notion_id FROM platform.jobs j WHERE ${SQL_JOB_EXCLUDE_STAGE2C_J}`,
    )).map((row) => row.notion_id);
    assert.equal(visibleJobs.includes(REAL_EMORO_JOB), true);
    assert.equal(visibleJobs.includes(REAL_EMPORO_JOB), true);
    assert.equal(visibleJobs.includes(NOTE_JOB), true);
    assert.equal(visibleJobs.includes("stage2c-synthetic-emoro"), false);
    assert.equal(visibleJobs.includes(emoro.jobId), false);
    assert.equal(visibleJobs.includes(emporo.jobId), false);

    const counts = await countRealProductionRows(db.query);
    assert.equal(counts.jobs, 3);
    assert.equal(counts.invoices, 5);
    assert.equal(counts.billing_docs, 5);

    const fingerprinted = await db.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM platform.invoices
        WHERE NOT (coalesce(invoice_number, '') ~ '${SQL_SESSION_INVOICE_NUMBER}' AND coalesce(job_id, '') ~ '${SQL_SESSION_JOB_ID}' AND inactive IS TRUE)
          AND invoice_number IN ('TEST_INV_R12A', 'TESTxINVxR1ABC', 'EMB_INV_0199', 'EMP_INV_0201')`,
    );
    assert.equal(fingerprinted.length, 4);
    const before = await fingerprintProductionTables(db.query);
    const after = await fingerprintProductionTables(db.query);
    assert.deepEqual(after, before);
  } finally {
    await db.close();
  }
});

test("pre-069 fingerprint ignores no synthetic rows and leaves business counts unchanged", async () => {
  const db = await openReadyPg();
  try {
    await db.query(
      `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
       VALUES ('job-pre-069', 'emoro', 'business job', 'has_contact', 'In Progress', false)`,
    );
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, inactive)
       VALUES ('inv-pre-069', 'emoro', 'EMB_INV_0300', 'job-pre-069', 'Sent', 'Final', false)`,
    );
    const before = await countRealProductionRows(db.query);
    const fingerprints = await fingerprintProductionTables(db.query);
    const again = await countRealProductionRows(db.query);
    assert.equal(before.jobs, again.jobs);
    assert.equal(before.invoices, again.invoices);
    assert.equal(before.jobs >= 1, true);
    assert.equal(before.invoices >= 1, true);
    assert.equal(Boolean(fingerprints.jobs), true);
    const schema = await db.query<{ present: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
    );
    assert.equal(schema[0]?.present, false);
  } finally {
    await db.close();
  }
});

test("leftover scan uses the anchored session invoice predicate on real PostgreSQL", async () => {
  const db = await openReadyPg();
  try {
    assert.equal(await leftoverNeverAcceptedQueuedSynthetic(db.query), false);
  } finally {
    await db.close();
  }
});
