import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { writeSyncedInvoice } from "@/lib/platform/sync/copy";
import { writeOwnedInvoiceStatus } from "@/lib/platform/invoices/status-write";
import { writeInvoiceWithLifecycle, detectInvoiceSchemaCapability, invoiceChaseStillAllowed } from "@/lib/platform/invoices/lifecycle-write";
import { applyInvoiceLifecycleBackfill } from "@/lib/platform/invoices/lifecycle-backfill";
import { runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";
import { runMissedSteps } from "@/lib/platform/aftercare/run";
import { openIsolatedPg } from "./isolated-pg";

const emoroId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const otherId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2";

function invoicePage(id: string, number: string, status: string) {
  return {
    id,
    properties: {
      "Invoice ID": { type: "title", title: [{ plain_text: number }] },
      Status: { type: "select", select: { name: status } },
      "Invoice Type": { type: "select", select: { name: "Final" } },
      "Invoice Amount (Exc.GST)": { type: "number", number: 10 },
      "URL Deposit": { type: "url", url: "https://example.test/deposit" },
    },
  };
}

async function seedInvoice(query: (text: string, params?: unknown[]) => Promise<unknown[]>, input: {
  id: string;
  business: string;
  number: string;
  status: string;
  paidDate?: string | null;
  paymentStatus?: string;
  review?: string | null;
}) {
  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, issue_date, paid_date, amount_ex_gst)
     VALUES ($1, $2, $3, $4, 'Final', '2026-10-01', $5, 40)`,
    [input.id, input.business, input.number, input.status, input.paidDate ?? null],
  );
  if (input.paymentStatus) {
    await query(`UPDATE platform.invoices SET payment_status = $2, document_status = 'issued', delivery_status = 'sent' WHERE notion_id = $1`, [input.id, input.paymentStatus]);
  }
  if (input.review) {
    await query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen, last_write_source, last_event_at)
       VALUES ($1, $2, 1, $3, 'manual_status', '2026-12-20T00:00:00Z')`,
      [input.id, input.review, input.status],
    );
  }
}

test("F15 sync and status-write keep the other entity untouched on legacy and full schemas", async () => {
  for (const lifecycle of [false, true]) {
    const db = await openIsolatedPg({ lifecycle });
    try {
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
         VALUES ($1, 'emoro', 'EMB_INV_0701', 'Sent (Final Tax Invoice)', 'Final', 40)`,
        [emoroId],
      );
      await db.query(
        `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, url)
         VALUES ('doc-emoro', 'emoro', 'invoice', $1, 'deposit_url', 'https://example.test/emoro')`,
        [emoroId],
      );
      await writeSyncedInvoice(db.query, "emporo", invoicePage(emoroId, "EPB_INV_0701", "Paid (Final)"));
      const row = await db.query<{ business: string; status: string }>(
        `SELECT business, status FROM platform.invoices WHERE notion_id = $1`,
        [emoroId],
      );
      assert.equal(row[0]?.business, "emoro");
      assert.equal(row[0]?.status, "Sent (Final Tax Invoice)");
      const docs = await db.query<{ id: string }>(`SELECT id FROM platform.documents WHERE parent_id = $1`, [emoroId]);
      assert.equal(docs.length, 1);
      assert.equal(docs[0]?.id, "doc-emoro");
      if (lifecycle) {
        const audit = await db.query(`SELECT notion_id FROM platform.invoice_lifecycle_backfill_audit WHERE business = 'emporo'`);
        assert.equal(audit.length, 0);
      }
      const status = await writeOwnedInvoiceStatus({
        query: db.query,
        business: "emporo",
        notionId: emoroId,
        status: "Paid (Final)",
        paidDate: "2026-12-21",
      });
      assert.equal(status.ok, false);
      const after = await db.query<{ status: string; paid_date: string | null }>(
        `SELECT status, paid_date FROM platform.invoices WHERE notion_id = $1`,
        [emoroId],
      );
      assert.equal(after[0]?.status, "Sent (Final Tax Invoice)");
      assert.equal(after[0]?.paid_date, null);
    } finally {
      await db.close();
    }
  }
});

test("F16 chasing gates block paid, pending, missing review, and dual-entity collisions", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, completed_at) VALUES ('job-f16', 'emoro', 'TEST chase', 'has_contact', 'Invoicing (final)', '2026-09-01')`);
    await seedInvoice(db.query, { id: emoroId, business: "emoro", number: "TEST_INV_S916", status: "Sent (Final Tax Invoice)", review: "auto_mapped", paymentStatus: "unpaid" });
    await db.query(`UPDATE platform.invoices SET job_id = 'job-f16' WHERE notion_id = $1`, [emoroId]);
    await db.query(
      `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, is_test, sections)
       VALUES ('55555555-5555-4555-8555-555555555555', 'emoro', 'job-f16', 'invoice', 'TEST_INV_S916', 'final', 1, 'test', true,
         '{"invoiceType":"final","issueDate":"2026-10-01","dueDate":"2026-11-01","paidAt":"","reminderSentAt":""}'::jsonb)`,
    );
    await db.query(`INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ('55555555-5555-4555-8555-555555555555', 'test', 'sent', '{}'::jsonb)`);

    const sent: string[] = [];
    const positive = await runInvoiceReminders({
      query: db.query,
      env: {},
      today: "2026-12-20",
      dryRun: false,
      loadPm: async () => "",
      send: async (message) => {
        sent.push(message.to);
        return true;
      },
    });
    assert.equal(positive.sent, 1);
    assert.equal(sent.length, 1);
    const marked = await db.query<{ reminder: string | null }>(`SELECT sections->>'reminderSentAt' AS reminder FROM platform.billing_docs WHERE number = 'TEST_INV_S916'`);
    assert.equal((marked[0]?.reminder ?? "").trim() !== "", true);

    await db.query(`UPDATE platform.billing_docs SET sections = sections - 'reminderSentAt' WHERE number = 'TEST_INV_S916'`);
    let listed = false;
    const blocked: string[] = [];
    const query = (async (text: string, params: unknown[] = []) => {
      const rows = await db.query(text, params);
      if (!listed && text.includes("FROM platform.billing_docs d")) {
        listed = true;
        await db.query(`UPDATE platform.invoices SET payment_status = 'paid' WHERE notion_id = $1`, [emoroId]);
      }
      return rows;
    }) as typeof db.query;
    const aborted = await runInvoiceReminders({
      query,
      env: {},
      today: "2026-12-20",
      dryRun: false,
      loadPm: async () => "",
      send: async (message) => {
        blocked.push(message.to);
        return true;
      },
    });
    assert.equal(blocked.length, 0);
    assert.equal(aborted.sent, 0);
    const unmarked = await db.query<{ reminder: string | null }>(`SELECT sections->>'reminderSentAt' AS reminder FROM platform.billing_docs WHERE number = 'TEST_INV_S916'`);
    assert.equal((unmarked[0]?.reminder ?? "").trim(), "");

    await db.query(`UPDATE platform.invoices SET status = 'Sent (Final Tax Invoice)', paid_date = NULL, payment_status = 'part_paid' WHERE notion_id = $1`, [emoroId]);
    assert.equal(await invoiceChaseStillAllowed(db.query, { business: "emoro", notionId: emoroId, number: "TEST_INV_S916" }), false);

    await db.query(`UPDATE platform.invoices SET payment_status = 'unpaid' WHERE notion_id = $1`, [emoroId]);
    await db.query(`DELETE FROM platform.invoice_lifecycle_review WHERE notion_id = $1`, [emoroId]);
    assert.equal(await invoiceChaseStillAllowed(db.query, { business: "emoro", notionId: emoroId }), false);

    await seedInvoice(db.query, { id: otherId, business: "emporo", number: "TEST_INV_S916", status: "Sent (Final Tax Invoice)", review: "auto_mapped", paymentStatus: "unpaid" });
    assert.equal(await invoiceChaseStillAllowed(db.query, { business: "emoro", number: "TEST_INV_S916" }), false);

    const aftercareSent: string[] = [];
    const aftercare = await runMissedSteps({
      query: db.query,
      today: "2026-12-20",
      dryRun: false,
      env: { PLATFORM_NATIVE_AFTERCARE: "1" },
      send: async (alert) => {
        aftercareSent.push(alert.jobId);
        return true;
      },
    });
    assert.equal(aftercare.sent, 0);
    assert.equal(aftercareSent.length, 0);
  } finally {
    await db.close();
  }
});

test("F13 low-trust writes cannot clear pending review or erase an authoritative event time", async () => {
  const db = await openIsolatedPg();
  try {
    await seedInvoice(db.query, { id: emoroId, business: "emoro", number: "EMB_INV_0713", status: "Refund", review: "pending_manual_review" });
    const pending = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: emoroId,
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      source: "notion_sync",
      mode: "status_only",
    });
    assert.equal(pending.action, "keep");
    const review = await db.query<{ review_state: string; status: string; last_event_at: Date | string }>(
      `SELECT r.review_state, i.status, r.last_event_at
       FROM platform.invoice_lifecycle_review r JOIN platform.invoices i ON i.notion_id = r.notion_id
       WHERE r.notion_id = $1`,
      [emoroId],
    );
    assert.equal(review[0]?.review_state, "pending_manual_review");
    assert.equal(review[0]?.status, "Refund");

    await seedInvoice(db.query, { id: otherId, business: "emoro", number: "EMB_INV_0714", status: "Sent (Final Tax Invoice)", review: "auto_mapped" });
    await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: otherId,
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      source: "manual_status",
      eventAt: null,
      mode: "status_only",
    });
    const kept = await db.query<{ last_event_at: Date | string | null }>(
      `SELECT last_event_at FROM platform.invoice_lifecycle_review WHERE notion_id = $1`,
      [otherId],
    );
    assert.equal(kept[0]?.last_event_at == null, false);
    const stale = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: otherId,
      business: "emoro",
      status: "Draft",
      paidDate: null,
      source: "manual_status",
      eventAt: "2026-12-01T00:00:00.000Z",
      mode: "status_only",
    });
    assert.equal(stale.action, "keep");
    const status = await db.query<{ status: string }>(`SELECT status FROM platform.invoices WHERE notion_id = $1`, [otherId]);
    assert.equal(status[0]?.status, "Sent (Final Tax Invoice)");
  } finally {
    await db.close();
  }
});

test("F14 schema capability distinguishes clean legacy, full lifecycle, partial, and anomalous readiness", async () => {
  const legacy = await openIsolatedPg({ lifecycle: false });
  try {
    assert.equal(await detectInvoiceSchemaCapability(legacy.query), "clean_legacy");
  } finally {
    await legacy.close();
  }
  const full = await openIsolatedPg();
  try {
    assert.equal(await detectInvoiceSchemaCapability(full.query), "full_lifecycle");
  } finally {
    await full.close();
  }
  const partialColumns = await openIsolatedPg({ migrations: ["056_email_outbox_invoice_lifecycle.sql"] });
  try {
    assert.equal(await detectInvoiceSchemaCapability(partialColumns.query), "partial_or_invalid");
    await assert.rejects(() => writeInvoiceWithLifecycle({
      query: partialColumns.query,
      notionId: emoroId,
      business: "emoro",
      status: "Draft",
      paidDate: null,
      source: "manual_status",
      legacyWrite: async () => {
        throw new Error("legacy fallback must not run");
      },
    }));
  } finally {
    await partialColumns.close();
  }
  const partialTables = await openIsolatedPg({ migrations: ["064_invoice_lifecycle_backfill_audit.sql"] });
  try {
    assert.equal(await detectInvoiceSchemaCapability(partialTables.query), "partial_or_invalid");
  } finally {
    await partialTables.close();
  }
  const anomalous = await openIsolatedPg();
  try {
    const capability = await detectInvoiceSchemaCapability((async (text, params = []) => {
      if (text.includes("information_schema") || text.includes("pg_catalog") || text.includes("pg_proc")) {
        throw Object.assign(new Error("permission denied for catalog"), { code: "42501" });
      }
      return anomalous.query(text, params);
    }) as typeof anomalous.query);
    assert.equal(capability, "partial_or_invalid");
  } finally {
    await anomalous.close();
  }
});

test("F17 full reconcile SQL covers paid stage mappings, missing audit, version order, and zero versus null", async () => {
  const db = await openIsolatedPg();
  try {
    await seedInvoice(db.query, { id: emoroId, business: "emoro", number: "EMB_INV_0717", status: "Paid (Stage 1)", paidDate: "2026-11-02", review: null });
    await db.query(`UPDATE platform.invoices SET amount_ex_gst = 0 WHERE notion_id = $1`, [emoroId]);
    await applyInvoiceLifecycleBackfill(db.query);
    const reconcile = readFileSync(new URL("../db/checks/invoice_lifecycle_reconcile.sql", import.meta.url), "utf8");
    const statements = reconcile.split(";").map((part) => part.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
    const clean = [];
    for (const statement of statements) clean.push(await db.query<Record<string, unknown>>(statement));
    const cleanDrift = clean.flatMap((rows) => rows.filter((row) => typeof row.notion_id === "string"));
    assert.equal(cleanDrift.length, 0);

    await db.query(`UPDATE platform.invoices SET payment_status = 'unpaid' WHERE notion_id = $1`, [emoroId]);
    const mapped = [];
    for (const statement of statements) mapped.push(await db.query<Record<string, unknown>>(statement));
    assert.equal(mapped.flatMap((rows) => rows).some((row) => row.notion_id === emoroId && row.payment_status === "unpaid"), true);
    await db.query(`UPDATE platform.invoices SET payment_status = 'paid' WHERE notion_id = $1`, [emoroId]);

    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
       VALUES ('ccccccccccccccccccccccccccccccc3', 'emoro', 'EMB_INV_0718', 'Draft', 'Final', 12)`,
    );
    const missing = [];
    for (const statement of statements) missing.push(await db.query<Record<string, unknown>>(statement));
    assert.equal(missing.flatMap((rows) => rows).some((row) => row.notion_id === "ccccccccccccccccccccccccccccccc3" && "legacy_amount_ex_gst" in row), true);

    await applyInvoiceLifecycleBackfill(db.query);
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_backfill_audit (
         notion_id, business, legacy_status, legacy_paid_date, legacy_amount_ex_gst,
         document_status, delivery_status, payment_status, review_state, mapping_rule, paid_date_precision, batch_id, lifecycle_version, created_at
       ) VALUES ($1, 'emoro', 'Paid (Stage 1)', '2026-11-02', 99, 'issued', 'sent', 'paid', 'auto_mapped', 'paid_with_date', 'date_only', 'later-clock', 0, '2026-12-30T00:00:00Z')`,
      [emoroId],
    );
    const ordered = [];
    for (const statement of statements) ordered.push(await db.query<Record<string, unknown>>(statement));
    assert.equal(ordered.flatMap((rows) => rows).some((row) => row.notion_id === emoroId && Number(row.legacy_amount_ex_gst) === 99), false);

    await db.query(`UPDATE platform.invoices SET amount_ex_gst = NULL WHERE notion_id = $1`, [emoroId]);
    const nulled = [];
    for (const statement of statements) nulled.push(await db.query<Record<string, unknown>>(statement));
    assert.equal(nulled.flatMap((rows) => rows).some((row) => row.notion_id === emoroId && row.amount_ex_gst == null), true);
  } finally {
    await db.close();
  }
});
