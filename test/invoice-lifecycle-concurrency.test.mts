import assert from "node:assert/strict";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import {
  decideInvoiceLifecycleWrite,
  writeInvoiceWithLifecycle,
} from "@/lib/platform/invoices/lifecycle-write";
import { upsertInvoice } from "@/lib/platform/store";
import { openIsolatedPg } from "./isolated-pg";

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
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, {
      notionId: "inv-1",
      business: "emoro",
      invoiceNumber: "EMB_INV_0001",
      jobId: "",
      propertyId: "",
      customerId: "",
      status: "Sent (Final Tax Invoice)",
      invoiceType: "Final",
      issueDate: "2026-11-01",
      paidDate: "",
      dueDate: "",
      reminderSend: false,
      pmEmail: "",
      amountExGst: "",
      createdAt: "",
      documents: [],
    });
    const paid = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-1",
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-12-21",
      source: "manual_paid",
      eventAt: "2026-12-21T00:00:00.000Z",
      mode: "status_only",
    });
    assert.equal(paid.action, "apply");
    const stale = await writeInvoiceWithLifecycle({
      query: db.query,
      notionId: "inv-1",
      business: "emoro",
      status: "Sent (Final Tax Invoice)",
      paidDate: null,
      source: "notion_sync",
      eventAt: "2026-12-21T01:00:00.000Z",
      mode: "status_only",
    });
    assert.equal(stale.action, "keep");
    const row = await db.query<{ status: string; payment_status: string; paid_date: string | null }>(
      `SELECT status, payment_status, paid_date FROM platform.invoices WHERE notion_id = 'inv-1'`,
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.payment_status, "paid");
    assert.equal(row[0]?.paid_date, "2026-12-21");
  } finally {
    await db.close();
  }
});
