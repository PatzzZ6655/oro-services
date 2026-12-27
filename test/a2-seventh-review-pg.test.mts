import assert from "node:assert/strict";
import test from "node:test";
import { copyPlatform } from "@/lib/platform/copy";
import { platformSources } from "@/lib/platform/catalog";
import type { FetchLike } from "@/lib/platform/notion";
import { markOwnedInvoiceReminder } from "@/lib/platform/invoices/make-file";
import { attachQueryTransaction, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import { openIsolatedPg } from "./isolated-pg";

const invoiceId = "55555555555555555555555555555555";

function invoiceFetch(status: string, docId: string): FetchLike {
  const sources = platformSources.emoro;
  return async (input) => {
    const id = /data_sources\/([0-9a-f-]+)\/query/.exec(String(input))?.[1] ?? "";
    const results = id === sources.invoices
      ? [{
        id: invoiceId,
        created_time: "2026-01-02T00:00:00.000Z",
        properties: {
          "Invoice ID": { type: "title", title: [{ plain_text: "EMB_INV_1001" }] },
          Status: { type: "select", select: { name: status } },
          "Invoice Type": { type: "select", select: { name: "Final" } },
          "Issue Date": { type: "date", date: { start: "2026-04-01" } },
          "Invoice Amount (Exc.GST)": { type: "number", number: 40 },
          "Doc ID (Final Invoice)": { type: "rich_text", rich_text: [{ plain_text: docId }] },
        },
      }]
      : [];
    return new Response(JSON.stringify({ results, has_more: false }), { status: 200 });
  };
}

function hookedQuery(db: Awaited<ReturnType<typeof openIsolatedPg>>, hook: (text: string, params: unknown[], next: Query) => Promise<unknown[]>): Query {
  const query: Query = async <T,>(text: string, params: unknown[] = []) => hook(text, params, db.query) as Promise<T[]>;
  return attachQueryTransaction(query, (fn) => runQueryTransaction(db.query, async (tx) => {
    const wrapped: Query = async <T,>(text: string, params: unknown[] = []) => hook(text, params, tx) as Promise<T[]>;
    attachQueryTransaction(wrapped, async (inner) => inner(wrapped));
    return fn(wrapped);
  }));
}

test("F16 clean_legacy reminder mark accepts an unpaid invoice and rejects paid or partial schema", async () => {
  const unpaid = await openIsolatedPg({ lifecycle: false });
  try {
    await unpaid.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_1101', 'Sent (Final Tax Invoice)', 'Final', false)`,
      [invoiceId],
    );
    assert.equal(await markOwnedInvoiceReminder(unpaid.query, invoiceId, "emoro"), true);
    const marked = await unpaid.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(marked[0]?.reminder_send, true);
  } finally {
    await unpaid.close();
  }

  const paid = await openIsolatedPg({ lifecycle: false });
  try {
    await paid.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, paid_date, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_1102', 'Paid (Final)', 'Final', '2026-12-20', false)`,
      [invoiceId],
    );
    assert.equal(await markOwnedInvoiceReminder(paid.query, invoiceId, "emoro"), false);
    const row = await paid.query<{ reminder_send: boolean; status: string }>(
      `SELECT reminder_send, status FROM platform.invoices WHERE notion_id = $1`,
      [invoiceId],
    );
    assert.equal(row[0]?.reminder_send, false);
    assert.equal(row[0]?.status, "Paid (Final)");
  } finally {
    await paid.close();
  }

  const partial = await openIsolatedPg({ migrations: ["056_email_outbox_invoice_lifecycle.sql"] });
  try {
    await partial.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_1103', 'Sent (Final Tax Invoice)', 'Final', false)`,
      [invoiceId],
    );
    assert.equal(await markOwnedInvoiceReminder(partial.query, invoiceId, "emoro"), false);
    const row = await partial.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(row[0]?.reminder_send, false);
  } finally {
    await partial.close();
  }
});

test("F15 copyPlatform attachment failure rolls back the invoice row, attachments, and lifecycle side effects", async () => {
  for (const lifecycle of [false, true]) {
    const db = await openIsolatedPg({ lifecycle });
    try {
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
         VALUES ($1, 'emoro', 'EMB_INV_OLD', 'Draft', 'Final', 10)`,
        [invoiceId],
      );
      await db.query(
        `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id)
         VALUES ($1, 'emoro', 'invoice', $2, 'final_doc', 'keep-doc')`,
        [`${invoiceId}:final_doc`, invoiceId],
      );
      if (lifecycle) {
        await db.query(
          `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen, last_write_source)
           VALUES ($1, 'auto_mapped', 1, 'Draft', 'copy_platform')`,
          [invoiceId],
        );
      }
      const query = hookedQuery(db, async (text, params, next) => {
        if (text.includes("INSERT INTO platform.documents") && text.includes("'invoice'")) {
          throw new Error("attachment insert failed");
        }
        return next(text, params);
      });
      await assert.rejects(() => copyPlatform({
        query,
        token: "test-token",
        fetchImpl: invoiceFetch("Sent (Final Tax Invoice)", "new-doc"),
        businesses: ["emoro"],
      }), /attachment insert failed/);
      const invoice = await db.query<{ status: string; invoice_number: string; amount_ex_gst: string }>(
        `SELECT status, invoice_number, amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = $1`,
        [invoiceId],
      );
      assert.equal(invoice[0]?.status, "Draft");
      assert.equal(invoice[0]?.invoice_number, "EMB_INV_OLD");
      assert.equal(Number(invoice[0]?.amount_ex_gst), 10);
      const docs = await db.query<{ external_id: string | null }>(
        `SELECT external_id FROM platform.documents WHERE parent_id = $1`,
        [invoiceId],
      );
      assert.equal(docs.length, 1);
      assert.equal(docs[0]?.external_id, "keep-doc");
      if (lifecycle) {
        const review = await db.query<{ review_state: string; lifecycle_version: number; legacy_status_seen: string }>(
          `SELECT review_state, lifecycle_version, legacy_status_seen FROM platform.invoice_lifecycle_review WHERE notion_id = $1`,
          [invoiceId],
        );
        assert.equal(review[0]?.review_state, "auto_mapped");
        assert.equal(review[0]?.lifecycle_version, 1);
        assert.equal(review[0]?.legacy_status_seen, "Draft");
        const audit = await db.query(`SELECT notion_id FROM platform.invoice_lifecycle_backfill_audit WHERE notion_id = $1`, [invoiceId]);
        assert.equal(audit.length, 0);
      }
    } finally {
      await db.close();
    }
  }
});
