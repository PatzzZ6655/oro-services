import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { upsertInvoice } from "@/lib/platform/store";
import { applyInvoiceLifecycleBackfill } from "@/lib/platform/invoices/lifecycle-backfill";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import { listFinalUnpaidInvoices } from "@/lib/platform/billing/invoice-doc";
import { runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";
import { invoiceChaseStillAllowed, invoiceReminderMarkAllowed } from "@/lib/platform/invoices/lifecycle-write";
import { mapLegacyInvoiceStatus } from "@/lib/platform/invoices/lifecycle-map";
import { buildSchemaMigrationRegistration, computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { openIsolatedPg } from "./isolated-pg";
import { pinnedClientQuery } from "./invoice-query-runtime";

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

async function runReconcile(query: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) {
  const reconcile = readFileSync(new URL("../db/checks/invoice_lifecycle_reconcile.sql", import.meta.url), "utf8");
  const statements = reconcile.split(";").map((part) => part.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
  for (const statement of statements) assert.match(statement, /^SELECT\b/i);
  const results: Record<string, unknown>[][] = [];
  for (const statement of statements) results.push(await query(statement));
  return results;
}

function driftRows(results: Record<string, unknown>[][]): Record<string, unknown>[] {
  return results.flatMap((rows) => rows.filter((row) => typeof row.notion_id === "string"));
}

test("F17 reconcile SQL reports exact zero drift and catches each tampered dimension", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, { ...sample, status: "Sent (Final Tax Invoice)", paidDate: "", amountExGst: "40.00" });
    await applyInvoiceLifecycleBackfill(db.query);
    const clean = await runReconcile(db.query);
    assert.equal(driftRows(clean).length, 0);

    await db.query(`UPDATE platform.invoices SET amount_ex_gst = NULL WHERE notion_id = $1`, [sample.notionId]);
    const amountDrift = driftRows(await runReconcile(db.query));
    assert.equal(amountDrift.some((row) => row.notion_id === sample.notionId && "legacy_amount_ex_gst" in row), true);
    await db.query(`UPDATE platform.invoices SET amount_ex_gst = 40 WHERE notion_id = $1`, [sample.notionId]);

    await db.query(`UPDATE platform.invoices SET business = 'emporo' WHERE notion_id = $1`, [sample.notionId]);
    const entityDrift = driftRows(await runReconcile(db.query));
    assert.equal(entityDrift.some((row) => row.notion_id === sample.notionId && row.invoice_business === "emporo"), true);
    await db.query(`UPDATE platform.invoices SET business = 'emoro' WHERE notion_id = $1`, [sample.notionId]);

    await db.query(`UPDATE platform.invoices SET paid_date = '2026-13-40' WHERE notion_id = $1`, [sample.notionId]);
    const dateDrift = driftRows(await runReconcile(db.query));
    assert.equal(dateDrift.some((row) => row.notion_id === sample.notionId && row.paid_date === "2026-13-40"), true);
    await db.query(`UPDATE platform.invoices SET paid_date = NULL WHERE notion_id = $1`, [sample.notionId]);
    await db.query(
      `UPDATE platform.invoice_lifecycle_review SET legacy_paid_date_seen = NULL WHERE notion_id = $1`,
      [sample.notionId],
    );

    await db.query(`UPDATE platform.invoices SET payment_status = 'paid' WHERE notion_id = $1`, [sample.notionId]);
    const lifecycleDrift = driftRows(await runReconcile(db.query));
    assert.equal(lifecycleDrift.some((row) => row.notion_id === sample.notionId && row.payment_status === "paid"), true);
    await db.query(`UPDATE platform.invoices SET payment_status = 'unpaid' WHERE notion_id = $1`, [sample.notionId]);

    await db.query(`DELETE FROM platform.invoice_lifecycle_review WHERE notion_id = $1`, [sample.notionId]);
    const missing = driftRows(await runReconcile(db.query));
    assert.equal(missing.some((row) => row.notion_id === sample.notionId && row.status === "Sent (Final Tax Invoice)"), true);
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

test("F13 native send cannot overwrite paid status, manual adjudication, or a newer event", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    const paid = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Sent",
      paidDate: null,
      source: "native_sent",
      mode: "status_only",
    });
    assert.equal(paid.action, "keep");
    const paidRow = await db.query<{ status: string; paid_date: string | null }>(
      `SELECT status, paid_date FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(paidRow[0]?.status, "Paid (Final)");
    assert.equal(paidRow[0]?.paid_date, "2026-11-03");

    await db.query(
      `UPDATE platform.invoice_lifecycle_review
       SET review_state = 'manually_adjudicated', last_write_source = 'manual_adjudication'
       WHERE notion_id = $1`,
      [sample.notionId],
    );
    const adjudicated = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Sent",
      paidDate: null,
      source: "native_sent",
      mode: "status_only",
    });
    assert.equal(adjudicated.action, "keep");
    const review = await db.query<{ review_state: string; status: string }>(
      `SELECT r.review_state, i.status
       FROM platform.invoice_lifecycle_review r
       JOIN platform.invoices i ON i.notion_id = r.notion_id
       WHERE r.notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(review[0]?.review_state, "manually_adjudicated");
    assert.equal(review[0]?.status, "Paid (Final)");

    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-newer",
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      source: "manual_status",
      eventAt: "2026-12-22T00:00:00.000Z",
      invoiceNumber: "EMB_INV_0091",
    });
    const stale = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-newer",
      business: "emoro",
      status: "Sent",
      paidDate: null,
      source: "native_sent",
      eventAt: "2026-12-21T00:00:00.000Z",
      mode: "status_only",
    });
    assert.equal(stale.action, "keep");
    const newer = await db.query<{ status: string }>(`SELECT status FROM platform.invoices WHERE notion_id = 'inv-newer'`);
    assert.equal(newer[0]?.status, "Sent (Final Tax Invoice)");
  } finally {
    await db.close();
  }
});

test("F14 anomalous atomic results fail closed and status-only writes never create invoices", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, { ...sample, status: "Sent (Final Tax Invoice)", paidDate: "" });
    let legacyWrites = 0;
    await assert.rejects(() => writeInvoiceWithLifecycle({
      query: (async (text, params = []) => {
        if (text.includes("write_invoice_lifecycle")) return [{ action: "nope", reason: "", out_notion_id: "", out_lifecycle_version: 0 }];
        return db.query(text, params);
      }) as typeof db.query,
      notionId: sample.notionId,
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-11-04",
      source: "manual_paid",
      mode: "status_only",
      legacyWrite: async () => {
        legacyWrites += 1;
      },
    }));
    assert.equal(legacyWrites, 0);
    const unchanged = await db.query<{ status: string }>(`SELECT status FROM platform.invoices WHERE notion_id = $1`, [sample.notionId]);
    assert.equal(unchanged[0]?.status, "Sent (Final Tax Invoice)");

    const missing = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "missing-invoice",
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-11-04",
      source: "manual_paid",
      mode: "status_only",
    });
    assert.equal(missing.reason, "invoice_not_found");
    const created = await db.query<{ notion_id: string }>(`SELECT notion_id FROM platform.invoices WHERE notion_id = 'missing-invoice'`);
    assert.equal(created.length, 0);
  } finally {
    await db.close();
  }
});

test("F15 legacy-only fallback preserves amounts, rejects entity conflicts, and survives concurrent writes", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await upsertInvoice(db.query, sample);
    await upsertInvoice(db.query, { ...sample, amountExGst: "" });
    const kept = await db.query<{ amount_ex_gst: string | null }>(
      `SELECT amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(Number(kept[0]?.amount_ex_gst), 88);

    await upsertInvoice(db.query, { ...sample, business: "emporo", amountExGst: "12.00", status: "Sent (Final Tax Invoice)", paidDate: "" });
    const entity = await db.query<{ business: string; status: string; amount_ex_gst: string }>(
      `SELECT business, status, amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(entity[0]?.business, "emoro");
    assert.equal(entity[0]?.status, "Paid (Final)");
    assert.equal(Number(entity[0]?.amount_ex_gst), 88);

    const other = await db.pool.connect();
    try {
      await Promise.all([
        upsertInvoice(db.query, { ...sample, amountExGst: "" }),
        upsertInvoice(pinnedClientQuery(other), { ...sample, amountExGst: "" }),
      ]);
    } finally {
      other.release();
    }
    const concurrent = await db.query<{ amount_ex_gst: string | null }>(
      `SELECT amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = $1`,
      [sample.notionId],
    );
    assert.equal(Number(concurrent[0]?.amount_ex_gst), 88);
    assert.notEqual(concurrent[0]?.amount_ex_gst, "0");
  } finally {
    await db.close();
  }
});

test("F16 payment or pending review between list and send aborts chasing with zero sends and marks", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ('job-chase', 'emoro', 'TEST chase', 'has_contact', 'Invoicing (final)')`);
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date)
       VALUES ('inv-chase', 'emoro', 'TEST_INV_S901', 'job-chase', 'Sent (Final Tax Invoice)', 'Final', '2026-10-01')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
       VALUES ('inv-chase', 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
    );
    await db.query(
      `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, is_test, sections)
       VALUES ('44444444-4444-4444-8444-444444444444', 'emoro', 'job-chase', 'invoice', 'TEST_INV_S901', 'final', 1, 'test', true,
         '{"invoiceType":"final","issueDate":"2026-10-01","dueDate":"2026-11-01","paidAt":"","reminderSentAt":""}'::jsonb)`,
    );
    await db.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail)
       VALUES ('44444444-4444-4444-8444-444444444444', 'test', 'sent', '{}'::jsonb)`,
    );

    const sent: string[] = [];
    let listed = false;
    const query = (async (text: string, params: unknown[] = []) => {
      const rows = await db.query(text, params);
      if (!listed && text.includes("FROM platform.billing_docs d")) {
        listed = true;
        await db.query(`UPDATE platform.invoices SET status = 'Paid (Final)', paid_date = '2026-12-21' WHERE notion_id = 'inv-chase'`);
      }
      return rows;
    }) as typeof db.query;
    const summary = await runInvoiceReminders({
      query,
      env: {},
      today: "2026-12-20",
      dryRun: false,
      loadPm: async () => "",
      send: async (message) => {
        sent.push(message.to);
        return true;
      },
    });
    assert.equal(sent.length, 0);
    assert.equal(summary.sent, 0);
    const marks = await db.query<{ reminder: string | null }>(
      `SELECT sections->>'reminderSentAt' AS reminder FROM platform.billing_docs WHERE number = 'TEST_INV_S901'`,
    );
    assert.equal((marks[0]?.reminder ?? "").trim(), "");

    await db.query(`UPDATE platform.invoices SET status = 'Sent (Final Tax Invoice)', paid_date = NULL WHERE notion_id = 'inv-chase'`);
    await db.query(`UPDATE platform.invoice_lifecycle_review SET review_state = 'pending_manual_review' WHERE notion_id = 'inv-chase'`);
    assert.equal(await invoiceChaseStillAllowed(db.query, { business: "emoro", notionId: "inv-chase", number: "TEST_INV_S901" }), false);
  } finally {
    await db.close();
  }
});

test("F18 concurrent ledger registration is idempotent for the same checksum and conflicts on a different checksum", async () => {
  const db = await openIsolatedPg();
  try {
    const checksum = computeMigrationChecksum("same-ledger");
    const other = computeMigrationChecksum("other-ledger");
    const left = await db.pool.connect();
    const right = await db.pool.connect();
    try {
      const same = await Promise.all([
        left.query(`SELECT platform.register_schema_migration($1, $2, $3, $4) AS result`, ["010_same.sql", checksum, "batch-left", null]),
        right.query(`SELECT platform.register_schema_migration($1, $2, $3, $4) AS result`, ["010_same.sql", checksum, "batch-right", null]),
      ]);
      assert.equal(same.every((item) => item.rows[0]?.result === "inserted" || item.rows[0]?.result === "idempotent"), true);
      const rows = await db.query<{ checksum: string }>(`SELECT checksum FROM platform.schema_migrations WHERE migration_id = '010_same.sql'`);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.checksum, checksum);

      const conflict = await Promise.allSettled([
        left.query(`SELECT platform.register_schema_migration($1, $2, $3, $4) AS result`, ["011_conflict.sql", checksum, "batch-left", null]),
        right.query(`SELECT platform.register_schema_migration($1, $2, $3, $4) AS result`, ["011_conflict.sql", other, "batch-right", null]),
      ]);
      assert.equal(conflict.some((item) => item.status === "rejected"), true);
      const kept = await db.query<{ checksum: string }>(`SELECT checksum FROM platform.schema_migrations WHERE migration_id = '011_conflict.sql'`);
      assert.equal(kept.length, 1);
      assert.equal(kept[0]?.checksum === checksum || kept[0]?.checksum === other, true);
    } finally {
      left.release();
      right.release();
    }
  } finally {
    await db.close();
  }
});
