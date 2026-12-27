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

function title(text: string) {
  return { type: "title", title: [{ plain_text: text }] };
}
function select(name: string) {
  return { type: "select", select: { name } };
}
function page(id: string, properties: Record<string, unknown>) {
  return { id, created_time: "2026-01-02T00:00:00.000Z", properties };
}

function invoiceFetch(business: "emoro" | "emporo", status: string, docId: string): FetchLike {
  const sources = platformSources[business];
  return async (input) => {
    const id = /data_sources\/([0-9a-f-]+)\/query/.exec(String(input))?.[1] ?? "";
    const results = id === sources.invoices
      ? [page(invoiceId, {
        "Invoice ID": title(business === "emoro" ? "EMB_INV_1001" : "EPB_INV_1001"),
        Status: select(status),
        "Invoice Type": select("Final"),
        "Issue Date": { type: "date", date: { start: "2026-04-01" } },
        "Invoice Amount (Exc.GST)": { type: "number", number: 40 },
        "Doc ID (Final Invoice)": { type: "rich_text", rich_text: [{ plain_text: docId }] },
      })]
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

test("F15 copyPlatform rejects a cross-entity invoice and leaves the other company row and attachments intact", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
       VALUES ($1, 'emoro', 'EMB_INV_1001', 'Sent (Final Tax Invoice)', 'Final', 40)`,
      [invoiceId],
    );
    await db.query(
      `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id)
       VALUES ($1, 'emoro', 'invoice', $2, 'final_doc', 'emoro-doc')`,
      [`${invoiceId}:final_doc`, invoiceId],
    );
    const copied = await copyPlatform({
      query: db.query,
      token: "test-token",
      fetchImpl: invoiceFetch("emporo", "Paid (Final)", "emporo-doc"),
      businesses: ["emporo"],
    });
    const invoice = await db.query<{ business: string; status: string; invoice_number: string }>(
      `SELECT business, status, invoice_number FROM platform.invoices WHERE notion_id = $1`,
      [invoiceId],
    );
    assert.equal(invoice[0]?.business, "emoro");
    assert.equal(invoice[0]?.status, "Sent (Final Tax Invoice)");
    assert.equal(invoice[0]?.invoice_number, "EMB_INV_1001");
    const docs = await db.query<{ business: string; external_id: string | null }>(
      `SELECT business, external_id FROM platform.documents WHERE parent_id = $1`,
      [invoiceId],
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.business, "emoro");
    assert.equal(docs[0]?.external_id, "emoro-doc");
    assert.equal(copied.report.counts.find((row) => row.business === "emporo" && row.entity === "invoices")?.copied, 0);
  } finally {
    await db.close();
  }
});

test("F15 copyPlatform updates a same-entity invoice and its attachments", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, amount_ex_gst)
       VALUES ($1, 'emoro', 'EMB_INV_OLD', 'Draft', 'Final', 10)`,
      [invoiceId],
    );
    await db.query(
      `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id)
       VALUES ($1, 'emoro', 'invoice', $2, 'final_doc', 'old-doc')`,
      [`${invoiceId}:final_doc`, invoiceId],
    );
    const copied = await copyPlatform({
      query: db.query,
      token: "test-token",
      fetchImpl: invoiceFetch("emoro", "Sent (Final Tax Invoice)", "new-doc"),
      businesses: ["emoro"],
    });
    const invoice = await db.query<{ status: string; invoice_number: string }>(
      `SELECT status, invoice_number FROM platform.invoices WHERE notion_id = $1`,
      [invoiceId],
    );
    assert.equal(invoice[0]?.status, "Sent (Final Tax Invoice)");
    assert.equal(invoice[0]?.invoice_number, "EMB_INV_1001");
    const docs = await db.query<{ external_id: string | null }>(
      `SELECT external_id FROM platform.documents WHERE business = 'emoro' AND parent_id = $1`,
      [invoiceId],
    );
    assert.equal(docs[0]?.external_id, "new-doc");
    assert.equal(copied.report.counts.find((row) => row.business === "emoro" && row.entity === "invoices")?.copied, 1);
  } finally {
    await db.close();
  }
});

test("F15 copyPlatform attachment replacement failure leaves the original attachments untouched", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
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
    const query = hookedQuery(db, async (text, params, next) => {
      if (text.includes("INSERT INTO platform.documents") && text.includes("'invoice'")) {
        throw new Error("attachment insert failed");
      }
      return next(text, params);
    });
    await assert.rejects(() => copyPlatform({
      query,
      token: "test-token",
      fetchImpl: invoiceFetch("emoro", "Sent (Final Tax Invoice)", "new-doc"),
      businesses: ["emoro"],
    }));
    const invoice = await db.query<{ status: string; invoice_number: string }>(
      `SELECT status, invoice_number FROM platform.invoices WHERE notion_id = $1`,
      [invoiceId],
    );
    assert.equal(invoice[0]?.status, "Draft");
    assert.equal(invoice[0]?.invoice_number, "EMB_INV_OLD");
    const docs = await db.query<{ external_id: string | null }>(
      `SELECT external_id FROM platform.documents WHERE parent_id = $1`,
      [invoiceId],
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.external_id, "keep-doc");
  } finally {
    await db.close();
  }
});

async function seedReminder(db: Awaited<ReturnType<typeof openIsolatedPg>>, reminderSend: boolean) {
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
     VALUES ($1, 'emoro', 'EMB_INV_1002', 'Sent (Final Tax Invoice)', 'Final', $2)`,
    [invoiceId, reminderSend],
  );
  await db.query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ($1, 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
    [invoiceId],
  );
}

test("F16 reminder mark rolls back its own claim and never clears a concurrent committed true", async () => {
  const happy = await openIsolatedPg();
  try {
    await seedReminder(happy, false);
    assert.equal(await markOwnedInvoiceReminder(happy.query, invoiceId, "emoro"), true);
    const marked = await happy.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(marked[0]?.reminder_send, true);
  } finally {
    await happy.close();
  }

  const before = await openIsolatedPg();
  try {
    await seedReminder(before, false);
    const query = hookedQuery(before, async (text, params, next) => {
      if (text.includes("FOR UPDATE") && text.includes("FROM platform.invoices")) {
        const other = await before.pool.connect();
        try {
          await other.query(`UPDATE platform.invoices SET reminder_send = true WHERE notion_id = $1`, [invoiceId]);
          await other.query(
            `UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`,
            [invoiceId],
          );
        } finally {
          other.release();
        }
      }
      return next(text, params);
    });
    assert.equal(await markOwnedInvoiceReminder(query, invoiceId, "emoro"), false);
    const row = await before.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(row[0]?.reminder_send, true);
  } finally {
    await before.close();
  }

  const during = await openIsolatedPg();
  try {
    await seedReminder(during, false);
    let claimed = false;
    const query = hookedQuery(during, async (text, params, next) => {
      const rows = await next(text, params);
      if (!claimed && text.includes("SET reminder_send = true") && text.includes("RETURNING")) {
        claimed = true;
        await next(
          `UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`,
          [invoiceId],
        );
      }
      return rows;
    });
    assert.equal(await markOwnedInvoiceReminder(query, invoiceId, "emoro"), false);
    assert.equal(claimed, true);
    const row = await during.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(row[0]?.reminder_send, false);
  } finally {
    await during.close();
  }

  const overlap = await openIsolatedPg();
  try {
    await seedReminder(overlap, false);
    const other = await overlap.pool.connect();
    let otherUpdated = false;
    const query = hookedQuery(overlap, async (text, params, next) => {
      const rows = await next(text, params);
      if (!otherUpdated && text.includes("SET reminder_send = true") && text.includes("RETURNING")) {
        otherUpdated = true;
        await next(
          `UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`,
          [invoiceId],
        );
      }
      return rows;
    });
    try {
      assert.equal(await markOwnedInvoiceReminder(query, invoiceId, "emoro"), false);
      await other.query(`UPDATE platform.invoices SET reminder_send = true WHERE notion_id = $1`, [invoiceId]);
    } finally {
      other.release();
    }
    const row = await overlap.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [invoiceId]);
    assert.equal(row[0]?.reminder_send, true);
  } finally {
    await overlap.close();
  }
});
