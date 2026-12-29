import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { upsertInvoice } from "@/lib/platform/store";
import { openIsolatedPg } from "./isolated-pg";
import { attachPgMemInvoiceRuntime } from "./invoice-query-runtime";
import {
  invoiceLifecycleWriteReady,
  preserveVerifiedAmount,
  syncInvoiceLifecycleAfterWrite,
} from "@/lib/platform/invoices/lifecycle-write";

const storeSource = readFileSync(new URL("../src/lib/platform/store.ts", import.meta.url), "utf8");
const syncSource = readFileSync(new URL("../src/lib/platform/sync/copy.ts", import.meta.url), "utf8");
const docSource = readFileSync(new URL("../src/lib/platform/invoices/doc-source.ts", import.meta.url), "utf8");
const statusSource = readFileSync(new URL("../src/lib/platform/invoices/status-write.ts", import.meta.url), "utf8");
const makeFileSource = readFileSync(new URL("../src/lib/platform/invoices/make-file.ts", import.meta.url), "utf8");

function memory(withLifecycle: boolean): Query {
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
    invoice_number text,
    job_id text,
    property_id text,
    customer_id text,
    status text,
    invoice_type text,
    issue_date text,
    paid_date text,
    amount_ex_gst numeric,
    reminder_send boolean DEFAULT false,
    pm_email text,
    notion_created_at timestamptz,
    copied_at timestamptz DEFAULT now()
    ${withLifecycle ? `,
    document_status text NOT NULL DEFAULT 'draft',
    delivery_status text NOT NULL DEFAULT 'not_sent',
    payment_status text NOT NULL DEFAULT 'unpaid',
    paid_at timestamptz` : ""}
  )`);
  if (withLifecycle) {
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
  }
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const query: Query = async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
  return attachPgMemInvoiceRuntime(db, pool, query);
}

const sample = {
  notionId: "inv-1",
  business: "emoro" as const,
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
  amountExGst: "40.00",
  createdAt: "",
  documents: [],
};

test("every invoice writer calls the shared lifecycle dual-write helper", () => {
  assert.match(storeSource, /writeInvoiceWithLifecycle/);
  assert.match(syncSource, /writeInvoiceWithLifecycle/);
  assert.match(docSource, /writeInvoiceWithLifecycle/);
  assert.match(statusSource, /writeInvoiceWithLifecycle/);
  assert.match(makeFileSource, /writeInvoiceWithLifecycle/);
  assert.match(docSource, /invoice copy write failed/);
  assert.doesNotMatch(docSource, /\.catch\(\(\) => undefined\)/);
});

test("dual-write updates 3D columns when the new schema exists and falls back when it does not", async () => {
  const legacy = memory(false);
  assert.equal(await invoiceLifecycleWriteReady(legacy), false);
  await upsertInvoice(legacy, sample);
  const legacyRow = await legacy<{ status: string; amount_ex_gst: string }>(
    `SELECT status, amount_ex_gst::text AS amount_ex_gst FROM platform.invoices WHERE notion_id = 'inv-1'`,
  );
  assert.equal(legacyRow[0]?.status, "Sent (Final Tax Invoice)");

  const ready = await openIsolatedPg();
  try {
    assert.equal(await invoiceLifecycleWriteReady(ready.query), true);
    await upsertInvoice(ready.query, sample);
    const row = await ready.query<{ status: string; document_status: string; delivery_status: string; payment_status: string; paid_at: string | null }>(
      `SELECT status, document_status, delivery_status, payment_status, paid_at FROM platform.invoices WHERE notion_id = 'inv-1'`,
    );
    assert.equal(row[0]?.status, "Sent (Final Tax Invoice)");
    assert.equal(row[0]?.document_status, "issued");
    assert.equal(row[0]?.delivery_status, "sent");
    assert.equal(row[0]?.payment_status, "unpaid");
    assert.equal(row[0]?.paid_at, null);
  } finally {
    await ready.close();
  }
});

test("pending rows keep 056 defaults and paid_at is never fabricated", async () => {
  const db = await openIsolatedPg();
  const query = db.query;
  try {
  await upsertInvoice(query, { ...sample, notionId: "inv-pending", status: "Paid (Stage 1)", paidDate: "" });
  const row = await query<{ document_status: string; payment_status: string; review_state: string; paid_at: string | null }>(
    `SELECT i.document_status, i.payment_status, i.paid_at, r.review_state
     FROM platform.invoices i
     JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
     WHERE i.notion_id = 'inv-pending'`,
  );
  assert.equal(row[0]?.review_state, "pending_manual_review");
  assert.equal(row[0]?.document_status, "draft");
  assert.equal(row[0]?.payment_status, "unpaid");
  assert.equal(row[0]?.paid_at, null);
  } finally {
    await db.close();
  }
});

test("verified amounts are preserved when a later copy has no amount", () => {
  assert.equal(preserveVerifiedAmount("40.00", null), "40.00");
  assert.equal(preserveVerifiedAmount(null, null), null);
  assert.equal(preserveVerifiedAmount("40.00", "41.00"), "41.00");
});

test("manual status dual-write stays atomic with the legacy status", async () => {
  const db = await openIsolatedPg();
  try {
    await upsertInvoice(db.query, sample);
    await syncInvoiceLifecycleAfterWrite({
      query: db.query,
      notionId: "inv-1",
      business: "emoro",
      status: "Paid (Final)",
      paidDate: "2026-11-03",
      source: "manual_paid",
    });
    const row = await db.query<{ status: string; payment_status: string; paid_date: string; paid_at: string | null }>(
      `SELECT status, payment_status, paid_date, paid_at FROM platform.invoices WHERE notion_id = 'inv-1'`,
    );
    assert.equal(row[0]?.status, "Paid (Final)");
    assert.equal(row[0]?.paid_date, "2026-11-03");
    assert.equal(row[0]?.payment_status, "paid");
    assert.equal(row[0]?.paid_at, null);
  } finally {
    await db.close();
  }
});
