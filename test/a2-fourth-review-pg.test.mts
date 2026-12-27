import assert from "node:assert/strict";
import test from "node:test";
import { upsertInvoice } from "@/lib/platform/store";
import { writeSyncedInvoice } from "@/lib/platform/sync/copy";
import { writeInvoiceWithLifecycle, detectInvoiceSchemaCapability } from "@/lib/platform/invoices/lifecycle-write";
import { runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";
import { markOwnedInvoiceReminder } from "@/lib/platform/invoices/make-file";
import type { Query } from "@/lib/jobs/queries";
import { openIsolatedPg } from "./isolated-pg";
import { pinnedClientQuery } from "./invoice-query-runtime";
import { attachQueryTransaction, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

const emoroId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const hyphenatedId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";

function invoicePage(id: string, number: string, status: string, url = "https://example.test/deposit") {
  return {
    id,
    properties: {
      "Invoice ID": { type: "title", title: [{ plain_text: number }] },
      Status: { type: "select", select: { name: status } },
      "Invoice Type": { type: "select", select: { name: "Final" } },
      "Invoice Amount (Exc.GST)": { type: "number", number: 10 },
      "URL Deposit": { type: "url", url },
    },
  };
}

async function seedPaidCopy(query: Query) {
  await upsertInvoice(query, {
    notionId: "inv-paid-copy",
    business: "emoro",
    invoiceNumber: "EMB_INV_0801",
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
    amountExGst: "40.00",
    createdAt: "",
    documents: [],
  });
}

test("F13 native_sent cannot clear pending_manual_review or overwrite Refund", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, issue_date, amount_ex_gst)
       VALUES ($1, 'emoro', 'EMB_INV_0813', 'Refund', 'Final', '2026-10-01', 40)`,
      [emoroId],
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen, last_write_source)
       VALUES ($1, 'pending_manual_review', 1, 'Refund', 'native_sent')`,
      [emoroId],
    );
    const written = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: emoroId,
      business: "emoro",
      status: "Sent",
      paidDate: null,
      source: "native_sent",
      mode: "status_only",
    });
    assert.equal(written.action, "keep");
    assert.equal(written.reason, "pending_protected");
    const row = await db.query<{ status: string; review_state: string }>(
      `SELECT i.status, r.review_state
       FROM platform.invoices i
       JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
       WHERE i.notion_id = $1`,
      [emoroId],
    );
    assert.equal(row[0]?.status, "Refund");
    assert.equal(row[0]?.review_state, "pending_manual_review");
  } finally {
    await db.close();
  }
});

test("F13 Sent plus an old paid_date cannot downgrade an existing Paid row to unpaid", async () => {
  const db = await openIsolatedPg();
  try {
    await seedPaidCopy(db.query);
    const written = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-paid-copy",
      business: "emoro",
      status: "Sent",
      paidDate: "2026-11-03",
      source: "copy_platform",
      mode: "status_only",
    });
    assert.equal(written.action, "keep");
    const row = await db.query<{ status: string; paid_date: string | null; payment_status: string }>(
      `SELECT status, paid_date, payment_status FROM platform.invoices WHERE notion_id = 'inv-paid-copy'`,
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.paid_date, "2026-11-03");
    assert.equal(row[0]?.payment_status, "paid");
  } finally {
    await db.close();
  }
});

test("F14 catalog detection fails closed for a single column, partial objects, and permission errors", async () => {
  const legacy = await openIsolatedPg({ lifecycle: false });
  try {
    assert.equal(await detectInvoiceSchemaCapability(legacy.query), "clean_legacy");
    await legacy.query(`ALTER TABLE platform.invoices ADD COLUMN document_status text`);
    assert.equal(await detectInvoiceSchemaCapability(legacy.query), "partial_or_invalid");
  } finally {
    await legacy.close();
  }

  const partial = await openIsolatedPg({ lifecycle: false });
  try {
    await partial.query(`ALTER TABLE platform.invoices ADD COLUMN document_status text`);
    await partial.query(`CREATE TABLE platform.invoice_lifecycle_review (notion_id text PRIMARY KEY, review_state text)`);
    assert.equal(await detectInvoiceSchemaCapability(partial.query), "partial_or_invalid");
  } finally {
    await partial.close();
  }

  const full = await openIsolatedPg();
  try {
    assert.equal(await detectInvoiceSchemaCapability(full.query), "full_lifecycle");
    const denied = await detectInvoiceSchemaCapability((async (text, params = []) => {
      if (text.includes("information_schema") || text.includes("pg_catalog")) {
        throw Object.assign(new Error("permission denied for table columns"), { code: "42501" });
      }
      return full.query(text, params);
    }) as typeof full.query);
    assert.equal(denied, "partial_or_invalid");
    const anomalous = await detectInvoiceSchemaCapability((async () => [{ unexpected: true }]) as typeof full.query);
    assert.equal(anomalous, "partial_or_invalid");
  } finally {
    await full.close();
  }
});

test("F15 two-connection sync keeps the loser from writing attachments or a second entity row", async () => {
  for (const lifecycle of [false, true]) {
    const db = await openIsolatedPg({ lifecycle });
    try {
      await db.query(`ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
      const first = await db.pool.connect();
      const second = await db.pool.connect();
      const queryA = pinnedClientQuery(first);
      const queryB = pinnedClientQuery(second);
      try {
        await Promise.all([
          writeSyncedInvoice(queryA, "emoro", invoicePage(emoroId, "EMB_INV_0815", "Sent (Final Tax Invoice)", "https://example.test/emoro")),
          writeSyncedInvoice(queryB, "emporo", invoicePage(emoroId, "EPB_INV_0815", "Paid (Final)", "https://example.test/emporo")),
        ]);
      } finally {
        first.release();
        second.release();
      }
      const rows = await db.query<{ business: string; invoice_number: string }>(
        `SELECT business, invoice_number FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`,
        [emoroId],
      );
      assert.equal(rows.length, 1);
      const docs = await db.query<{ business: string; url: string | null }>(
        `SELECT business, url FROM platform.documents WHERE parent_id = $1 OR replace(parent_id, '-', '') = $2`,
        [emoroId, emoroId],
      );
      assert.equal(docs.every((doc) => doc.business === rows[0]?.business), true);
      assert.equal(docs.some((doc) => doc.business !== rows[0]?.business), false);
    } finally {
      await db.close();
    }
  }
});

test("F15 attachment conflict cannot overwrite another entity document and same-entity normalized IDs stay one row", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await db.query(`ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
       VALUES ($1, 'emoro', 'EMB_INV_0816', 'Sent (Final Tax Invoice)', 'Final', 40)`,
      [hyphenatedId],
    );
    await db.query(
      `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, url)
       VALUES ($1, 'emoro', 'invoice', $2, 'deposit_url', 'https://example.test/emoro')`,
      [`${emoroId}:deposit_url`, hyphenatedId],
    );
    await writeSyncedInvoice(db.query, "emporo", invoicePage(emoroId, "EPB_INV_0816", "Paid (Final)", "https://example.test/emporo"));
    const kept = await db.query<{ business: string; url: string | null }>(
      `SELECT business, url FROM platform.documents WHERE id = $1`,
      [`${emoroId}:deposit_url`],
    );
    assert.equal(kept[0]?.business, "emoro");
    assert.equal(kept[0]?.url, "https://example.test/emoro");

    await writeSyncedInvoice(db.query, "emoro", invoicePage(emoroId, "EMB_INV_0816B", "Sent (Final Tax Invoice)", "https://example.test/emoro-updated"));
    const invoices = await db.query<{ notion_id: string; invoice_number: string }>(
      `SELECT notion_id, invoice_number FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`,
      [emoroId],
    );
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0]?.notion_id, hyphenatedId);
    assert.equal(invoices[0]?.invoice_number, "EMB_INV_0816B");
  } finally {
    await db.close();
  }
});

async function seedChaseInvoice(query: Query, number: string) {
  await query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, completed_at) VALUES ('job-f16b', 'emoro', 'TEST chase', 'has_contact', 'Invoicing (final)', '2026-09-01')`);
  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date, reminder_send)
     VALUES ($1, 'emoro', $2, 'job-f16b', 'Sent (Final Tax Invoice)', 'Final', '2026-10-01', false)`,
    [emoroId, number],
  );
  await query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ($1, 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
    [emoroId],
  );
  await query(
    `INSERT INTO platform.billing_docs (id, business, job_id, kind, number, invoice_type, revision, created_by, is_test, sections)
     VALUES ('66666666-6666-4666-8666-666666666666', 'emoro', 'job-f16b', 'invoice', $1, 'final', 1, 'test', true,
       '{"invoiceType":"final","issueDate":"2026-10-01","dueDate":"2026-11-01","paidAt":"","reminderSentAt":""}'::jsonb)`,
    [number],
  );
  await query(`INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ('66666666-6666-4666-8666-666666666666', 'test', 'sent', '{}'::jsonb)`);
}

test("F16 post-list identity or payment changes reject with zero sends and zero wrong marks", async () => {
  const db = await openIsolatedPg();
  try {
    await seedChaseInvoice(db.query, "TEST_INV_S816");
    let listed = false;
    const sent: string[] = [];
    const query = (async (text: string, params: unknown[] = []) => {
      const rows = await db.query(text, params);
      if (!listed && text.includes("FROM platform.billing_docs d")) {
        listed = true;
        await db.query(`UPDATE platform.invoices SET invoice_number = 'TEST_INV_CHANGED' WHERE notion_id = $1`, [emoroId]);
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
    const marked = await db.query<{ reminder: string | null }>(
      `SELECT sections->>'reminderSentAt' AS reminder FROM platform.billing_docs WHERE id = '66666666-6666-4666-8666-666666666666'`,
    );
    assert.equal((marked[0]?.reminder ?? "").trim(), "");
  } finally {
    await db.close();
  }

  const lost = await openIsolatedPg();
  try {
    await seedChaseInvoice(lost.query, "TEST_INV_S817");
    let listed = false;
    const sent: string[] = [];
    const query = (async (text: string, params: unknown[] = []) => {
      const rows = await lost.query(text, params);
      if (!listed && text.includes("FROM platform.billing_docs d")) {
        listed = true;
        await lost.query(`DELETE FROM platform.invoice_lifecycle_review WHERE notion_id = $1`, [emoroId]);
        await lost.query(`DELETE FROM platform.invoices WHERE notion_id = $1`, [emoroId]);
      }
      return rows;
    }) as typeof lost.query;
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
  } finally {
    await lost.close();
  }

  const paid = await openIsolatedPg();
  try {
    await seedChaseInvoice(paid.query, "TEST_INV_S818");
    let listed = false;
    const sent: string[] = [];
    const query = (async (text: string, params: unknown[] = []) => {
      const rows = await paid.query(text, params);
      if (!listed && text.includes("FROM platform.billing_docs d")) {
        listed = true;
        await paid.query(`UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`, [emoroId]);
      }
      return rows;
    }) as typeof paid.query;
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
  } finally {
    await paid.close();
  }
});

test("F16 reminder_send rollback preserves a mark that was already true", async () => {
  const db = await openIsolatedPg();
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_0819', 'Sent (Final Tax Invoice)', 'Final', true)`,
      [emoroId],
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
       VALUES ($1, 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
      [emoroId],
    );
    let checks = 0;
    const query = attachQueryTransaction(async <T,>(text: string, params: unknown[] = []) => {
      const rows = await db.query(text, params);
      if (text.includes("FROM platform.invoices i") && text.includes("r.review_state")) {
        checks += 1;
        if (checks >= 2) {
          await db.query(`UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`, [emoroId]);
        }
      }
      return rows as T[];
    }, (fn) => runQueryTransaction(db.query, async (tx) => fn(async <T,>(text: string, params: unknown[] = []) => {
      const rows = await tx(text, params);
      if (text.includes("FROM platform.invoices i") && text.includes("r.review_state")) {
        checks += 1;
        if (checks >= 1) {
          await tx(`UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`, [emoroId]);
        }
      }
      return rows as T[];
    })));
    const marked = await markOwnedInvoiceReminder(query, emoroId, "emoro");
    assert.equal(marked, false);
    const row = await db.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [emoroId]);
    assert.equal(row[0]?.reminder_send, true);
  } finally {
    await db.close();
  }
});
