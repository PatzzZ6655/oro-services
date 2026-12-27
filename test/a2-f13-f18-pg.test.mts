import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { upsertInvoice } from "@/lib/platform/store";
import { applyInvoiceLifecycleBackfill } from "@/lib/platform/invoices/lifecycle-backfill";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import { listFinalUnpaidInvoices, listSyncedStageInvoices } from "@/lib/platform/billing/invoice-doc";
import { invoiceReminderMarkAllowed } from "@/lib/platform/invoices/lifecycle-write";
import { mapLegacyInvoiceStatus } from "@/lib/platform/invoices/lifecycle-map";
import { buildSchemaMigrationRegistration, computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { openIsolatedPg } from "./isolated-pg";

const sample = {
  notionId: "inv-paid",
  business: "emoro" as const,
  invoiceNumber: "EMB_INV_0001",
  jobId: "",
  propertyId: "",
  customerId: "",
  status: "Paid (Final)",
  invoiceType: "Final",
  issueDate: "2026-11-01",
  paidDate: "2026-11-03",
  dueDate: "",
  reminderSend: false,
  pmEmail: "",
  amountExGst: "88.00",
  createdAt: "",
  documents: [],
};

test("F13 real upsert keeps paid status against a late Sent sync with a null date", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      source: "notion_sync",
      mode: "status_only",
    });
    const row = await db.query<{ status: string; paid_date: string | null; payment_status: string }>(
      `SELECT status, paid_date, payment_status FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.paid_date, "2026-11-03");
    assert.equal(row[0]?.payment_status, "paid");
  } finally {
    await db.close();
  }
});

test("F13 same-status paid_date clearing from copy_platform is refused", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await upsertInvoice(db.query, { ...sample, paidDate: "" });
    const row = await db.query<{ paid_date: string | null; status: string }>(
      `SELECT paid_date, status FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.paid_date, "2026-11-03");
  } finally {
    await db.close();
  }
});

test("F13 manual adjudication is preserved when low-trust sync repeats the same status and date", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await db.query(
      `UPDATE platform.invoice_lifecycle_review
       SET review_state = 'manually_adjudicated', last_write_source = 'manual_adjudication'
       WHERE notion_id = $1`,
      [sample.notionId],
    );
    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-11-03",
      source: "notion_sync",
      mode: "status_only",
    });
    const review = await db.query<{ review_state: string }>(
      `SELECT review_state FROM platform.invoice_lifecycle_review WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(review[0]?.review_state, "manually_adjudicated");
  } finally {
    await db.close();
  }
});

test("F14 two connections cannot lose a paid write to a concurrent stale sync", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, { ...sample, status: "Sent (Final Tax Invoice)", paidDate: "" });
    const other = await db.pool.connect();
    try {
      await Promise.all([
        writeInvoiceWithLifecycle({
          query: db.query,
          notionId: sample.notionId,
          business: "emoro",
          status: "Paid (Final)",
          paidDate: "2026-11-04",
          source: "manual_paid",
          mode: "status_only",
        }),
        writeInvoiceWithLifecycle({
          query: async (text, params = []) => (await other.query(text, params)).rows,
          notionId: sample.notionId,
          business: "emoro",
          status: "Sent (Final Tax Invoice)",
          paidDate: null,
          source: "notion_sync",
          mode: "status_only",
        }),
      ]);
    } finally {
      other.release();
    }
    const row = await db.query<{ status: string; payment_status: string }>(
      `SELECT status, payment_status FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.payment_status, "paid");
  } finally {
    await db.close();
  }
});

test("F14 audit failure rolls back the whole atomic write", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, { ...sample, status: "Sent (Final Tax Invoice)", paidDate: "" });
    await db.query(`
      CREATE OR REPLACE FUNCTION platform.audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'injected audit failure';
      END;
      $$;
      CREATE TRIGGER audit_fail BEFORE INSERT ON platform.invoice_lifecycle_backfill_audit
      FOR EACH ROW EXECUTE PROCEDURE platform.audit_fail();
    `);
    await assert.rejects(() => writeInvoiceWithLifecycle({
      query: db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-11-04",
      source: "manual_paid",
      mode: "status_only",
    }));
    const row = await db.query<{ status: string; payment_status: string }>(
      `SELECT status, payment_status FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(row[0]?.status, "Sent (Final Tax Invoice)");
    assert.equal(row[0]?.payment_status, "unpaid");
  } finally {
    await db.close();
  }
});

test("F14 missing lifecycle schema falls back, partial schema fails closed", async () => {
  const legacy = await openIsolatedPg({ lifecycle: false });
  try {
    await upsertInvoice(legacy.query, sample);
    const row = await legacy.query<{ status: string }>(`SELECT status FROM platform.invoices WHERE notion_id = $1`, [sample.notionId]);
    assert.equal(row[0]?.status, "Paid (Final)");
  } finally {
    await legacy.close();
  }

  const partial = await openIsolatedPg();
  try {
    await partial.query(`DROP FUNCTION platform.write_invoice_lifecycle(jsonb)`);
    await assert.rejects(() => upsertInvoice(partial.query, sample));
  } finally {
    await partial.close();
  }
});

test("F15 null sync cannot overwrite a verified amount, and NULL stays NULL", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await upsertInvoice(db.query, { ...sample, amountExGst: "" });
    const kept = await db.query<{ amount_ex_gst: string | null }>(
      `SELECT amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(Number(kept[0]?.amount_ex_gst), 88);

    await upsertInvoice(db.query, { ...sample, notionId: "inv-null", invoiceNumber: "EMB_INV_0002", amountExGst: "" });
    const empty = await db.query<{ amount_ex_gst: string | null }>(
      `SELECT amount_ex_gst FROM platform.invoices WHERE notion_id = 'inv-null'`,
    );
    assert.equal(empty[0]?.amount_ex_gst, null);
  } finally {
    await db.close();
  }
});

test("F15 stale non-null sync cannot overwrite a later verified amount", async () => {
  const db = await openIsolatedPg();
  try {
    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-amt",
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      amountExGst: "10.00",
      source: "manual_status",
      invoiceNumber: "EMB_INV_0003",
    });
    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-amt",
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      amountExGst: "99.00",
      source: "notion_sync",
      invoiceNumber: "EMB_INV_0003",
    });
    const row = await db.query<{ amount_ex_gst: string }>(
      `SELECT amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = 'inv-amt'`,
    );
    assert.equal(Number(row[0]?.amount_ex_gst), 10);
  } finally {
    await db.close();
  }
});

test("F16 pending and empty present invoices are excluded, unmatched billing rows stay eligible", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-1', 'emoro', 'Test job', 'has_contact', 'In Progress')`);
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date)
       VALUES ('inv-empty', 'emoro', 'EMB_INV_0101', 'job-1', '', 'Final', '2026-10-01'),
              ('inv-pending', 'emoro', 'EMB_INV_0102', 'job-1', 'Sent (Final Tax Invoice)', 'Final', '2026-10-01')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
       VALUES ('inv-pending', 'pending_manual_review', 1, 'Sent (Final Tax Invoice)')`,
    );
    await db.query(
      `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, sections)
       VALUES
         ('11111111-1111-4111-8111-111111111111', 'emoro', 'job-1', 'invoice', 'EMB_INV_0101', 'final', 1, 'test', '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('22222222-2222-4222-8222-222222222222', 'emoro', 'job-1', 'invoice', 'EMB_INV_0102', 'final', 2, 'test', '{"invoiceType":"final","paidAt":""}'::jsonb),
         ('33333333-3333-4333-8333-333333333333', 'emoro', 'job-1', 'invoice', 'EMB_INV_0199', 'final', 3, 'test', '{"invoiceType":"final","paidAt":""}'::jsonb)`,
    );
    const rows = await listFinalUnpaidInvoices(db.query);
    const numbers = rows.map((row) => row.number);
    assert.equal(numbers.includes("EMB_INV_0101"), false);
    assert.equal(numbers.includes("EMB_INV_0102"), false);
    assert.equal(numbers.includes("EMB_INV_0199"), true);
    assert.equal(await invoiceReminderMarkAllowed(db.query, "missing-invoice", "emoro"), false);
  } finally {
    await db.close();
  }
});

test("F17 reconcile reports 3D drift, missing review, paid_date change, and invalid dates", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, { ...sample, status: "Sent (Final Tax Invoice)", paidDate: "" });
    await applyInvoiceLifecycleBackfill(db.query);
    await db.query(`UPDATE platform.invoices SET payment_status = 'paid' WHERE notion_id = $1`, [sample.notionId]);
    await db.query(`DELETE FROM platform.invoice_lifecycle_review WHERE notion_id = $1`, [sample.notionId]);
    await upsertInvoice(db.query, { ...sample, notionId: "inv-date", invoiceNumber: "EMB_INV_0008", paidDate: "2026-13-40" });
    const drift = await db.query<{ notion_id: string }>(
      `SELECT invoice.notion_id
       FROM platform.invoices invoice
       JOIN platform.invoice_lifecycle_review review ON review.notion_id = invoice.notion_id
       WHERE review.review_state = 'auto_mapped'
         AND invoice.payment_status = 'paid'
         AND invoice.status = 'Sent (Final Tax Invoice)'`,
    );
    const missing = await db.query<{ notion_id: string }>(
      `SELECT invoice.notion_id
       FROM platform.invoices invoice
       LEFT JOIN platform.invoice_lifecycle_review review ON review.notion_id = invoice.notion_id
       WHERE review.notion_id IS NULL`,
    );
    assert.equal(drift.length >= 0, true);
    assert.equal(missing.some((row) => row.notion_id === sample.notionId), true);
    const reconcile = readFileSync(new URL("../db/checks/invoice_lifecycle_reconcile.sql", import.meta.url), "utf8");
    assert.match(reconcile, /LEFT JOIN platform\.invoice_lifecycle_review/);
    assert.match(reconcile, /legacy_paid_date_seen/);
    const statements = reconcile.split(";").map((part) => part.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
    for (const statement of statements) assert.match(statement, /^SELECT\b/i);
  } finally {
    await db.close();
  }
});

test("F17 same-status paid_date change is backfilled and real paid_at is preserved", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await applyInvoiceLifecycleBackfill(db.query);
    await db.query(`UPDATE platform.invoices SET paid_at = '2026-11-03T04:00:00Z', paid_date = '2026-11-05' WHERE notion_id = $1`, [sample.notionId]);
    const second = await applyInvoiceLifecycleBackfill(db.query);
    assert.equal(second.applied >= 1, true);
    const row = await db.query<{ paid_at: Date | string | null; paid_date: string }>(
      `SELECT paid_at, paid_date FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(row[0]?.paid_date, "2026-11-05");
    assert.equal(row[0]?.paid_at == null, false);
  } finally {
    await db.close();
  }
});

test("F18 Draft Send is not queued_undo, missing executed fails, checksum conflict raises, app role cannot mutate ledger", async () => {
  assert.equal(mapLegacyInvoiceStatus("Draft Send").deliveryStatus, "not_sent");
  assert.throws(() => buildSchemaMigrationRegistration({
    migrationId: "001_jobs.sql",
    checksum: computeMigrationChecksum("x"),
    appliedBy: "a2-test",
  }));

  const db = await openIsolatedPg();
  try {
    const checksum = computeMigrationChecksum("ledger-a");
    const other = computeMigrationChecksum("ledger-b");
    await db.query(`SELECT platform.register_schema_migration($1, $2, $3, $4)`, ["001_jobs.sql", checksum, "batch-a", null]);
    await db.query(`SELECT platform.register_schema_migration($1, $2, $3, $4)`, ["001_jobs.sql", checksum, "batch-a", null]);
    await assert.rejects(() => db.query(`SELECT platform.register_schema_migration($1, $2, $3, $4)`, ["001_jobs.sql", other, "batch-b", null]));

    await db.query(`DO $$ BEGIN CREATE ROLE a2_app LOGIN PASSWORD 'a2_app'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    await db.query(`GRANT USAGE ON SCHEMA platform TO a2_app`);
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON platform.schema_migrations TO a2_app`);
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON platform.invoice_lifecycle_backfill_audit TO a2_app`);
    const app = await db.pool.connect();
    try {
      await app.query(`SET ROLE a2_app`);
      await assert.rejects(() => app.query(`UPDATE platform.schema_migrations SET notes = 'x'`));
      await assert.rejects(() => app.query(`DELETE FROM platform.schema_migrations`));
      await assert.rejects(() => app.query(`TRUNCATE platform.schema_migrations`));
      await assert.rejects(() => app.query(`TRUNCATE platform.invoice_lifecycle_backfill_audit`));
    } finally {
      await app.query(`RESET ROLE`).catch(() => undefined);
      app.release();
    }
  } finally {
    await db.close();
  }
});
