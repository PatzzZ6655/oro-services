import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import {
  applyInvoiceLifecycleBackfill,
  planInvoiceLifecycleBackfill,
} from "@/lib/platform/invoices/lifecycle-backfill";

const backfillSql = readFileSync(new URL("../db/migrations/065_invoice_lifecycle_backfill.sql", import.meta.url), "utf8");
const reconcileSql = readFileSync(new URL("../db/checks/invoice_lifecycle_reconcile.sql", import.meta.url), "utf8");
const migrateSource = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");

function memory(): { query: Query } {
  const db = newDb({ noAstCoverageCheck: true });
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `11111111-1111-4111-8111-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.none(`CREATE TABLE platform.invoices (
    notion_id text PRIMARY KEY,
    business text NOT NULL,
    invoice_number text NOT NULL,
    status text,
    paid_date text,
    amount_ex_gst numeric(12, 2),
    document_status text NOT NULL DEFAULT 'draft',
    delivery_status text NOT NULL DEFAULT 'not_sent',
    payment_status text NOT NULL DEFAULT 'unpaid',
    paid_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.invoice_lifecycle_review (
    notion_id text PRIMARY KEY,
    review_state text NOT NULL,
    lifecycle_version integer NOT NULL DEFAULT 1,
    legacy_status_seen text,
    last_write_source text,
    last_event_at timestamptz,
    legacy_paid_date_seen text,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  db.public.none(`CREATE TABLE platform.invoice_lifecycle_backfill_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    notion_id text NOT NULL,
    business text NOT NULL,
    legacy_status text,
    legacy_paid_date text,
    legacy_amount_ex_gst numeric,
    document_status text,
    delivery_status text,
    payment_status text,
    review_state text NOT NULL,
    mapping_rule text NOT NULL,
    paid_date_precision text NOT NULL,
    batch_id text NOT NULL,
    write_source text,
    lifecycle_version integer,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return {
    query: async (text, params = []) => {
      const result = await pool.query(text, params);
      return result.rows as never[];
    },
  };
}

async function seed(query: Query): Promise<void> {
  const rows = [
    ["inv-draft", "Draft", null, "10.00"],
    ["inv-sent", "Sent (Final Tax Invoice)", null, null],
    ["inv-stage", "Send (Stage 1 Tax Invoice)", null, null],
    ["inv-paid", "Paid (Final)", "2026-11-02", "88.00"],
    ["inv-overdue", "Overdue", null, null],
    ["inv-bad", "Bad Debt", null, null],
    ["inv-refund", "Refund", null, null],
    ["inv-empty", "", null, null],
    ["inv-paid-stage", "Paid (Stage 1)", null, null],
    ["inv-unknown", "Mystery", null, "12.50"],
  ] as const;
  for (const [id, status, paidDate, amount] of rows) {
    await query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, paid_date, amount_ex_gst)
       VALUES ($1, 'emoro', $1, $2, $3, $4)`,
      [id, status, paidDate, amount],
    );
  }
}

test("backfill plans mappings without changing legacy amounts or fabricating paid_at", () => {
  const plan = planInvoiceLifecycleBackfill([
    { notionId: "a", business: "emoro", status: "Paid (Final)", paidDate: "2026-11-02", amountExGst: "88.00" },
    { notionId: "b", business: "emoro", status: "Paid (Stage 1)", paidDate: null, amountExGst: null },
    { notionId: "c", business: "emoro", status: "Refund", paidDate: null, amountExGst: null, reviewState: "manually_adjudicated", lifecycleVersion: 3 },
  ]);
  assert.equal(plan[0]?.paymentStatus, "paid");
  assert.equal(plan[0]?.paidAt, null);
  assert.equal(plan[0]?.amountExGst, "88.00");
  assert.equal(plan[1]?.reviewState, "pending_manual_review");
  assert.equal(plan[1]?.applyLifecycleColumns, false);
  assert.equal(plan[2]?.skip, true);
  assert.equal(plan[2]?.skipReason, "manually_adjudicated");
});

test("local isolated backfill is idempotent, preserves legacy columns, and skips manual adjudication", async () => {
  const { query } = memory();
  await seed(query);
  await query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ('inv-refund', 'manually_adjudicated', 4, 'Refund')`,
  );

  const first = await applyInvoiceLifecycleBackfill(query, "test-batch");
  assert.equal(first.applied, 9);
  assert.equal(first.skipped, 1);
  assert.equal(first.pending, 3);

  const paid = await query<{ status: string; paid_date: string; amount_ex_gst: string; payment_status: string; paid_at: string | null }>(
    `SELECT status, paid_date, amount_ex_gst::text AS amount_ex_gst, payment_status, paid_at FROM platform.invoices WHERE notion_id = 'inv-paid'`,
  );
  assert.equal(paid[0]?.status, "Paid (Final)");
  assert.equal(paid[0]?.paid_date, "2026-11-02");
  assert.equal(Number(paid[0]?.amount_ex_gst), 88);
  assert.equal(paid[0]?.payment_status, "paid");
  assert.equal(paid[0]?.paid_at, null);

  const pending = await query<{ status: string; document_status: string; payment_status: string; review_state: string }>(
    `SELECT i.status, i.document_status, i.payment_status, r.review_state
     FROM platform.invoices i
     JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
     WHERE i.notion_id = 'inv-paid-stage'`,
  );
  assert.equal(pending[0]?.status, "Paid (Stage 1)");
  assert.equal(pending[0]?.review_state, "pending_manual_review");
  assert.equal(pending[0]?.document_status, "draft");
  assert.equal(pending[0]?.payment_status, "unpaid");

  const refund = await query<{ review_state: string; lifecycle_version: number }>(
    `SELECT review_state, lifecycle_version FROM platform.invoice_lifecycle_review WHERE notion_id = 'inv-refund'`,
  );
  assert.equal(refund[0]?.review_state, "manually_adjudicated");
  assert.equal(refund[0]?.lifecycle_version, 4);

  const amountRows = await query<{ amount_ex_gst: string | null }>(`SELECT amount_ex_gst FROM platform.invoices`);
  assert.equal(amountRows.filter((row) => row.amount_ex_gst != null).length, 3);
  assert.equal(amountRows.filter((row) => row.amount_ex_gst == null).length, 7);

  const second = await applyInvoiceLifecycleBackfill(query, "test-batch");
  assert.equal(second.applied, 0);
  assert.equal(second.skipped, 10);
  const audit = await query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoice_lifecycle_backfill_audit`);
  assert.equal(audit[0]?.n, "9");
});

test("065 backfill SQL never rewrites legacy invoice columns and reconcile SQL is SELECT only", () => {
  assert.match(backfillSql, /UPDATE platform\.invoices/);
  assert.doesNotMatch(backfillSql, /SET[\s\S]*\bstatus\s*=/);
  assert.doesNotMatch(backfillSql, /paid_date\s*=/);
  assert.doesNotMatch(backfillSql, /amount_ex_gst\s*=/);
  assert.match(backfillSql, /paid_at = invoice\.paid_at/);
  assert.match(backfillSql, /manually_adjudicated/);
  assert.match(backfillSql, /pending_manual_review/);
  assert.doesNotMatch(backfillSql, /\bDROP\b/i);
  assert.match(backfillSql, /does not apply this file to Neon/);

  const statements = reconcileSql
    .split(";")
    .map((part) => part.replace(/--[^\n]*/g, "").trim())
    .filter(Boolean);
  assert.equal(statements.length > 0, true);
  for (const statement of statements) {
    assert.match(statement, /^SELECT\b/i);
    assert.doesNotMatch(statement, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
  }
});

test("auto-migration list excludes 065 and earlier unlisted migrations", () => {
  assert.equal(migrateSource.includes("065_invoice_lifecycle_backfill.sql"), false);
  assert.equal(migrateSource.includes("066_invoice_lifecycle_atomic_write.sql"), false);
  assert.equal(migrateSource.includes("064_invoice_lifecycle_backfill_audit.sql"), false);
  assert.equal(migrateSource.includes("063_schema_migration_ledger.sql"), false);
  assert.equal(migrateSource.includes("056_email_outbox_invoice_lifecycle.sql"), false);
});
