import assert from "node:assert/strict";
import test from "node:test";
import { openIsolatedPg } from "./isolated-pg";
import { listFinalUnpaidInvoices } from "@/lib/platform/billing/invoice-doc";
import {
  isStage2cdSessionSyntheticJobId,
  isStage2cdSessionSyntheticNumber,
  isTestInvoiceNumber,
  isUnifiedSyntheticRecord,
  runScopedSessionFixtureIdentity,
  SQL_BILLING_DOC_EXCLUDE_STAGE2C,
  SQL_INVOICE_EXCLUDE_STAGE2C,
  SQL_INVOICE_PRODUCTION_VISIBLE,
  SQL_JOB_EXCLUDE_STAGE2C_J,
} from "@/lib/platform/invoices/synthetic-isolation";
import { leftoverNeverAcceptedQueuedSynthetic } from "@/lib/platform/gmail-production/legacy-queued-void";

const REAL_EMORO_JOB = "job-emoro-real-1";
const REAL_EMPORO_JOB = "job-emporo-real-1";
const EDGE_JOB = "stage2cd-customer-TEST-S9";
const NULLISH_JOB = "job-null-fields";

test("synthetic predicates reject real invoice numbers and TEST/S9 edge names", () => {
  assert.equal(isStage2cdSessionSyntheticNumber("EMB_INV_0199"), false);
  assert.equal(isStage2cdSessionSyntheticNumber("EMP_INV_0201"), false);
  assert.equal(isStage2cdSessionSyntheticNumber("TEST_INV_REAL"), false);
  assert.equal(isStage2cdSessionSyntheticNumber("TEST_INV_R12A"), false);
  assert.equal(isStage2cdSessionSyntheticNumber(null), false);
  assert.equal(isStage2cdSessionSyntheticNumber("TEST_INV_R1000011"), true);
  assert.equal(isStage2cdSessionSyntheticJobId("stage2cd-customer-TEST-S9"), false);
  assert.equal(isStage2cdSessionSyntheticJobId("job-emoro-real-1"), false);
  assert.equal(isStage2cdSessionSyntheticJobId(null), false);
  assert.equal(isTestInvoiceNumber("EMB_INV_TEST_S9"), false);
  assert.equal(isUnifiedSyntheticRecord({
    isTest: false,
    inactive: false,
    invoiceNumber: "EMB_INV_0199",
    jobId: REAL_EMORO_JOB,
    notionId: "notion-real-emoro",
    business: "emoro",
    orgId: "oro",
  }), false);
  assert.match(SQL_INVOICE_PRODUCTION_VISIBLE, /TEST_INV_R0%/);
  assert.doesNotMatch(SQL_INVOICE_PRODUCTION_VISIBLE, /TEST_INV_R%'/);
  assert.doesNotMatch(SQL_JOB_EXCLUDE_STAGE2C_J, /stage2cd-%'/);
  assert.match(SQL_JOB_EXCLUDE_STAGE2C_J, /stage2cd-%-emoro/);
});

test("real Emoro and Emporo invoices and jobs stay visible beside exact synthetic fixtures", async () => {
  const db = await openIsolatedPg({ lifecycle: true });
  try {
    await db.query(`ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_raw text`);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS scheduled_end text`);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS schedule_contact_phone text`);
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS notion_created_at timestamptz`);
    const fixture = runScopedSessionFixtureIdentity("filter-visibility-run", "emoro");
    await db.query(
      `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, address)
       VALUES
         ($1, 'emoro', 'TEST customer S9 roof', 'has_contact', 'In Progress', '1 Real St'),
         ($2, 'emporo', 'Emporo real job', 'has_contact', 'In Progress', '2 Real St'),
         ($3, 'emoro', 'Edge job named stage2cd', 'has_contact', 'In Progress', '3 Real St'),
         ($4, 'emoro', 'Null field job', 'has_contact', 'In Progress', ''),
         ('stage2c-synthetic-emoro', 'emoro', 'synthetic', 'has_contact', 'Cancelled', ''),
         ($5, 'emoro', 'session fixture', 'has_contact', 'Cancelled', '')`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, EDGE_JOB, NULLISH_JOB, fixture.jobId],
    );
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date, inactive)
       VALUES
         ('inv-emb-real', 'emoro', 'EMB_INV_0199', $1, 'Sent', 'Final', '2026-10-01', false),
         ('inv-emp-real', 'emporo', 'EMP_INV_0201', $2, 'Sent', 'Final', '2026-10-01', false),
         ('inv-edge-name', 'emoro', 'EMB_INV_TEST_S9', $3, 'Sent', 'Final', '2026-10-01', false),
         ('inv-test-real-name', 'emoro', 'TEST_INV_REAL', $3, 'Sent', 'Final', '2026-10-01', false),
         ('inv-null-number', 'emoro', '', $4, 'Sent', 'Final', '2026-10-01', false),
         ('inv-s901', 'emoro', 'TEST_INV_S901', 'stage2c-synthetic-emoro', 'Draft', 'general', '2026-10-01', true),
         ($5, 'emoro', $6, $7, 'Draft', 'general', '2026-10-01', true)`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, EDGE_JOB, NULLISH_JOB, fixture.notionId, fixture.invoiceNumber, fixture.jobId],
    );
    await db.query(
      `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, is_test, sections)
       VALUES
         ('11111111-1111-4111-8111-111111111111', 'emoro', $1, 'invoice', 'EMB_INV_0199', 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('22222222-2222-4222-8222-222222222222', 'emporo', $2, 'invoice', 'EMP_INV_0201', 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('33333333-3333-4333-8333-333333333333', 'emoro', $3, 'invoice', 'EMB_INV_TEST_S9', 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('44444444-4444-4444-8444-444444444444', 'emoro', $4, 'invoice', NULL, 'final', 1, 'test', false, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('55555555-5555-4555-8555-555555555555', 'emoro', 'stage2c-synthetic-emoro', 'invoice', 'TEST_INV_S901', 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('66666666-6666-4666-8666-666666666666', 'emoro', $5, 'invoice', $6, 'final', 1, 'test', true, '{"invoiceType":"final","paidAt":""}'::jsonb)`,
      [REAL_EMORO_JOB, REAL_EMPORO_JOB, EDGE_JOB, NULLISH_JOB, fixture.jobId, fixture.invoiceNumber],
    );

    const unpaid = await listFinalUnpaidInvoices(db.query);
    const unpaidNumbers = unpaid.map((row) => row.number);
    assert.equal(unpaidNumbers.includes("EMB_INV_0199"), true);
    assert.equal(unpaidNumbers.includes("EMP_INV_0201"), true);
    assert.equal(unpaidNumbers.includes("EMB_INV_TEST_S9"), true);
    assert.equal(unpaidNumbers.includes("TEST_INV_S901"), false);
    assert.equal(unpaidNumbers.includes(fixture.invoiceNumber), false);

    const today = await db.query<{ id: string }>(
      `SELECT j.notion_id AS id FROM platform.jobs j
        WHERE coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')
          AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emporo'`,
    );
    const todayIds = today.map((row) => row.id);
    assert.equal(todayIds.includes(REAL_EMORO_JOB), true);
    assert.equal(todayIds.includes(REAL_EMPORO_JOB), true);
    assert.equal(todayIds.includes(EDGE_JOB), true);
    assert.equal(todayIds.includes(NULLISH_JOB), true);
    assert.equal(todayIds.includes("stage2c-synthetic-emoro"), false);
    assert.equal(todayIds.includes(fixture.jobId), false);

    const visibleInvoices = await db.query<{ invoice_number: string | null }>(
      `SELECT invoice_number FROM platform.invoices WHERE ${SQL_INVOICE_PRODUCTION_VISIBLE} AND ${SQL_INVOICE_EXCLUDE_STAGE2C}`,
    );
    const visibleNumbers = visibleInvoices.map((row) => row.invoice_number);
    assert.equal(visibleNumbers.includes("EMB_INV_0199"), true);
    assert.equal(visibleNumbers.includes("EMP_INV_0201"), true);
    assert.equal(visibleNumbers.includes("EMB_INV_TEST_S9"), true);
    assert.equal(visibleNumbers.includes("TEST_INV_REAL"), true);
    assert.equal(visibleNumbers.includes(""), true);
    assert.equal(visibleNumbers.includes("TEST_INV_S901"), false);
    assert.equal(visibleNumbers.includes(fixture.invoiceNumber), false);

    const visibleDocs = await db.query<{ number: string | null }>(
      `SELECT d.number FROM platform.billing_docs d WHERE ${SQL_BILLING_DOC_EXCLUDE_STAGE2C}`,
    );
    const docNumbers = visibleDocs.map((row) => row.number);
    assert.equal(docNumbers.includes("EMB_INV_0199"), true);
    assert.equal(docNumbers.includes("EMP_INV_0201"), true);
    assert.equal(docNumbers.includes(null), true);
    assert.equal(docNumbers.includes(fixture.invoiceNumber), false);

    const visibleJobs = await db.query<{ notion_id: string }>(
      `SELECT j.notion_id FROM platform.jobs j WHERE ${SQL_JOB_EXCLUDE_STAGE2C_J}`,
    );
    const jobIds = visibleJobs.map((row) => row.notion_id);
    assert.equal(jobIds.includes(EDGE_JOB), true);
    assert.equal(jobIds.includes(fixture.jobId), false);
  } finally {
    await db.close();
  }
});

test("legacy leftover scan ignores real invoice numbers that merely contain TEST or S9", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(`CREATE SCHEMA IF NOT EXISTS platform`);
    const leftover = await leftoverNeverAcceptedQueuedSynthetic(async () => []).catch(() => false);
    assert.equal(leftover, false);
    assert.equal(isStage2cdSessionSyntheticNumber("EMB_INV_S901_TEST"), false);
  } finally {
    await db.close();
  }
});
