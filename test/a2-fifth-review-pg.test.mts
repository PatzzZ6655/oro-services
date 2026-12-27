import assert from "node:assert/strict";
import test from "node:test";
import { writeSyncedInvoice } from "@/lib/platform/sync/copy";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import { markOwnedInvoiceReminder } from "@/lib/platform/invoices/make-file";
import { attachQueryTransaction, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { openIsolatedPg } from "./isolated-pg";
import { pinnedClientQuery, statelessPgQuery } from "./invoice-query-runtime";

const compactId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const hyphenatedId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";

function invoicePage(id: string, number: string, status: string, url: string) {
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

async function prepareLegacy(db: Awaited<ReturnType<typeof openIsolatedPg>>) {
  await db.query(`ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
}

test("F15 stateless concurrent writes keep one normalized row for cross-entity and same-entity IDs", async () => {
  const cross = await openIsolatedPg({ lifecycle: false });
  try {
    await prepareLegacy(cross);
    const queryA = statelessPgQuery(cross.url);
    const queryB = statelessPgQuery(cross.url);
    await Promise.all([
      writeSyncedInvoice(queryA, "emoro", invoicePage(compactId, "EMB_INV_0915", "Sent (Final Tax Invoice)", "https://example.test/emoro")),
      writeSyncedInvoice(queryB, "emporo", invoicePage(hyphenatedId, "EPB_INV_0915", "Paid (Final)", "https://example.test/emporo")),
    ]);
    const rows = await cross.query<{ business: string }>(
      `SELECT business FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`,
      [compactId],
    );
    assert.equal(rows.length, 1);
    const docs = await cross.query<{ business: string }>(`SELECT business FROM platform.documents`);
    assert.equal(docs.every((doc) => doc.business === rows[0]?.business), true);
  } finally {
    await cross.close();
  }

  const same = await openIsolatedPg({ lifecycle: false });
  try {
    await prepareLegacy(same);
    const queryA = statelessPgQuery(same.url);
    const queryB = statelessPgQuery(same.url);
    await Promise.all([
      writeSyncedInvoice(queryA, "emoro", invoicePage(compactId, "EMB_INV_0916", "Sent (Final Tax Invoice)", "https://example.test/a")),
      writeSyncedInvoice(queryB, "emoro", invoicePage(hyphenatedId, "EMB_INV_0916B", "Sent (Final Tax Invoice)", "https://example.test/b")),
    ]);
    const rows = await same.query<{ notion_id: string }>(
      `SELECT notion_id FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`,
      [compactId],
    );
    assert.equal(rows.length, 1);
  } finally {
    await same.close();
  }
});

test("F15 lock or transaction failure fails closed and a failed write leaves zero side effects", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await prepareLegacy(db);
    const bare = (async (text: string, params: unknown[] = []) => (await db.pool.query(text, params)).rows) as typeof db.query;
    await assert.rejects(() => writeInvoiceWithLifecycle({
      query: bare,
      notionId: compactId,
      business: "emoro",
      status: "Draft",
      paidDate: null,
      source: "notion_sync",
      legacyWrite: async () => {
        throw new Error("legacy write must not run without a transaction");
      },
    }));

    const failing = attachQueryTransaction(db.query, async () => {
      throw new Error("transaction failed");
    });
    await assert.rejects(() => writeSyncedInvoice(failing, "emoro", invoicePage(compactId, "EMB_INV_0917", "Sent (Final Tax Invoice)", "https://example.test/fail")));
    const missing = await db.query(`SELECT notion_id FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`, [compactId]);
    assert.equal(missing.length, 0);
    const docs = await db.query(`SELECT id FROM platform.documents`);
    assert.equal(docs.length, 0);

    const lockFail = attachQueryTransaction(statelessPgQuery(db.url), async (fn) => {
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const tx = (async (text: string, params: unknown[] = []) => {
          if (text.includes("pg_advisory_xact_lock")) throw new Error("lock failed");
          return (await client.query(text, params)).rows;
        }) as typeof db.query;
        try {
          return await fn(tx);
        } finally {
          await client.query("ROLLBACK");
        }
      } finally {
        client.release();
      }
    });
    await assert.rejects(() => writeSyncedInvoice(lockFail, "emoro", invoicePage(compactId, "EMB_INV_0918", "Sent (Final Tax Invoice)", "https://example.test/lock")));
    assert.equal((await db.query(`SELECT notion_id FROM platform.invoices`)).length, 0);
    assert.equal((await db.query(`SELECT id FROM platform.documents`)).length, 0);

    await writeSyncedInvoice(statelessPgQuery(db.url), "emoro", invoicePage(compactId, "EMB_INV_0919", "Sent (Final Tax Invoice)", "https://example.test/ok"));
    const happy = await db.query<{ invoice_number: string; inactive: boolean }>(
      `SELECT invoice_number, inactive FROM platform.invoices WHERE replace(notion_id, '-', '') = $1`,
      [compactId],
    );
    assert.equal(happy[0]?.invoice_number, "EMB_INV_0919");
    assert.equal((await db.query(`SELECT id FROM platform.documents WHERE business = 'emoro'`)).length, 1);
  } finally {
    await db.close();
  }
});

test("F16 reminder mark rollback runs after a successful claim, and a concurrent true mark is preserved", async () => {
  const rollback = await openIsolatedPg();
  try {
    await rollback.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_0920', 'Sent (Final Tax Invoice)', 'Final', false)`,
      [compactId],
    );
    await rollback.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
       VALUES ($1, 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
      [compactId],
    );
    let claimed = false;
    const query = attachQueryTransaction(async <T,>(text: string, params: unknown[] = []) => rollback.query<T>(text, params), (fn) => runQueryTransaction(rollback.query, async (tx) => fn(async <T,>(text: string, params: unknown[] = []) => {
      const rows = await tx(text, params);
      if (!claimed && text.includes("SET reminder_send = true") && text.includes("RETURNING")) {
        claimed = true;
        await tx(
          `UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`,
          [compactId],
        );
      }
      return rows as T[];
    })));
    const marked = await markOwnedInvoiceReminder(query, compactId, "emoro");
    assert.equal(claimed, true);
    assert.equal(marked, false);
    const row = await rollback.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [compactId]);
    assert.equal(row[0]?.reminder_send, false);
  } finally {
    await rollback.close();
  }

  const race = await openIsolatedPg();
  try {
    await race.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, invoice_type, reminder_send)
       VALUES ($1, 'emoro', 'EMB_INV_0921', 'Sent (Final Tax Invoice)', 'Final', false)`,
      [compactId],
    );
    await race.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
       VALUES ($1, 'auto_mapped', 1, 'Sent (Final Tax Invoice)')`,
      [compactId],
    );
    let sawClaim = false;
    const query = attachQueryTransaction(async <T,>(text: string, params: unknown[] = []) => race.query<T>(text, params), (fn) => runQueryTransaction(race.query, async (tx) => fn(async <T,>(text: string, params: unknown[] = []) => {
      if (!sawClaim && text.includes("FOR UPDATE") && text.includes("FROM platform.invoices")) {
        sawClaim = true;
        const other = await race.pool.connect();
        try {
          await other.query(`UPDATE platform.invoices SET reminder_send = true WHERE notion_id = $1`, [compactId]);
          await other.query(
            `UPDATE platform.invoices SET payment_status = 'paid', status = 'Paid (Final)', paid_date = '2026-12-20' WHERE notion_id = $1`,
            [compactId],
          );
        } finally {
          other.release();
        }
      }
      return tx<T>(text, params);
    })));
    const marked = await markOwnedInvoiceReminder(query, compactId, "emoro");
    assert.equal(sawClaim, true);
    assert.equal(marked, false);
    const row = await race.query<{ reminder_send: boolean }>(`SELECT reminder_send FROM platform.invoices WHERE notion_id = $1`, [compactId]);
    assert.equal(row[0]?.reminder_send, true);
  } finally {
    await race.close();
  }
});

test("F15 pinned-connection happy path still writes one owned invoice", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    await prepareLegacy(db);
    const client = await db.pool.connect();
    try {
      await writeSyncedInvoice(pinnedClientQuery(client), "emoro", invoicePage(compactId, "EMB_INV_0922", "Sent (Final Tax Invoice)", "https://example.test/pin"));
    } finally {
      client.release();
    }
    const row = await db.query<{ business: string }>(`SELECT business FROM platform.invoices WHERE notion_id = $1`, [compactId]);
    assert.equal(row[0]?.business, "emoro");
  } finally {
    await db.close();
  }
});
