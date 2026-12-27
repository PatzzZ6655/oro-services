import assert from "node:assert/strict";
import test from "node:test";
import { newDb } from "pg-mem";
import type { Query } from "@/lib/jobs/queries";
import {
  decideInvoiceLifecycleWrite,
  syncInvoiceLifecycleAfterWrite,
} from "@/lib/platform/invoices/lifecycle-write";

function memory(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `11111111-1111-4111-8111-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, search: string, replacement: string) => String(value ?? "").split(String(search)).join(String(replacement)),
  });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.none(`CREATE TABLE platform.invoices (
    notion_id text PRIMARY KEY,
    business text,
    status text,
    paid_date text,
    amount_ex_gst numeric,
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
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  db.public.none(`CREATE TABLE platform.invoice_lifecycle_backfill_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    notion_id text NOT NULL,
    business text NOT NULL,
    legacy_status text,
    legacy_paid_date text,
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
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("an expected lifecycle version mismatch is treated as a conflict", () => {
  const decision = decideInvoiceLifecycleWrite({
    notionId: "inv-1",
    status: "Sent (Final Tax Invoice)",
    paidDate: null,
    amountExGst: null,
    documentStatus: "issued",
    deliveryStatus: "sent",
    paymentStatus: "unpaid",
    reviewState: "auto_mapped",
    legacyStatusSeen: "Sent (Final Tax Invoice)",
    lifecycleVersion: 4,
    lastWriteSource: "manual_status",
    lastEventAt: "2026-12-20T00:00:00.000Z",
  }, {
    notionId: "inv-1",
    status: "Paid (Final)",
    paidDate: "2026-12-21",
    source: "manual_paid",
    expectedVersion: 3,
  });
  assert.equal(decision.action, "keep");
  assert.equal(decision.reason, "version_conflict");
});

test("concurrent dual-write leaves legacy status and 3D payment aligned", async () => {
  const query = memory();
  await query(
    `INSERT INTO platform.invoices (notion_id, business, status, paid_date)
     VALUES ('inv-1', 'emoro', 'Sent (Final Tax Invoice)', NULL)`,
  );
  await syncInvoiceLifecycleAfterWrite({
    query,
    notionId: "inv-1",
    business: "emoro",
    status: "Sent (Final Tax Invoice)",
    paidDate: null,
    source: "native_sent",
    eventAt: "2026-12-20T00:00:00.000Z",
  });
  await query(`UPDATE platform.invoices SET status = 'Paid (Final)', paid_date = '2026-12-21' WHERE notion_id = 'inv-1'`);
  const paid = await syncInvoiceLifecycleAfterWrite({
    query,
    notionId: "inv-1",
    business: "emoro",
    status: "Paid (Final)",
    paidDate: "2026-12-21",
    source: "manual_paid",
    eventAt: "2026-12-21T00:00:00.000Z",
  });
  assert.equal(paid.action, "apply");
  const stale = await syncInvoiceLifecycleAfterWrite({
    query,
    notionId: "inv-1",
    business: "emoro",
    status: "Sent (Final Tax Invoice)",
    paidDate: null,
    source: "notion_sync",
    eventAt: "2026-12-21T01:00:00.000Z",
  });
  assert.equal(stale.action, "keep");
  const row = await query<{ status: string; payment_status: string; paid_date: string | null }>(
    `SELECT status, payment_status, paid_date FROM platform.invoices WHERE notion_id = 'inv-1'`,
  );
  assert.equal(row[0]?.status, "Paid (Final)");
  assert.equal(row[0]?.payment_status, "paid");
  assert.equal(row[0]?.paid_date, "2026-12-21");
});
