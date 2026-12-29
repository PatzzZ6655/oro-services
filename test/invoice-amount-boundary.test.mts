import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { applyInvoiceLifecycleBackfill } from "@/lib/platform/invoices/lifecycle-backfill";
import { preserveVerifiedAmount } from "@/lib/platform/invoices/lifecycle-write";
import { upsertInvoice } from "@/lib/platform/store";
import { openIsolatedPg } from "./isolated-pg";

const a2Sources = [
  "../src/lib/platform/invoices/lifecycle-map.ts",
  "../src/lib/platform/invoices/lifecycle-backfill.ts",
  "../src/lib/platform/invoices/lifecycle-write.ts",
  "../src/lib/platform/invoices/lifecycle-read.ts",
  "../db/migrations/063_schema_migration_ledger.sql",
  "../db/migrations/064_invoice_lifecycle_backfill_audit.sql",
  "../db/migrations/065_invoice_lifecycle_backfill.sql",
  "../db/checks/invoice_lifecycle_reconcile.sql",
  "../db/migrations/066_invoice_lifecycle_atomic_write.sql",
].map((path) => ({ path, text: readFileSync(new URL(path, import.meta.url), "utf8") }));

const storeSource = readFileSync(new URL("../src/lib/platform/store.ts", import.meta.url), "utf8");
const syncSource = readFileSync(new URL("../src/lib/platform/sync/copy.ts", import.meta.url), "utf8");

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
    copied_at timestamptz DEFAULT now(),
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

test("A2 lifecycle modules never assign amount_ex_gst, invent zero, or read the amount cache", () => {
  for (const file of a2Sources) {
    if (!file.path.includes("066_invoice_lifecycle_atomic_write.sql") && !file.path.includes("invoice_lifecycle_reconcile.sql")) {
      assert.doesNotMatch(file.text, /amount_ex_gst\s*=/, file.path);
    }
    assert.doesNotMatch(file.text, /document_amount_cache/, file.path);
    if (!file.path.includes("invoice_lifecycle_reconcile.sql")) {
      assert.doesNotMatch(file.text, /amount_ex_gst\s*=\s*0/, file.path);
    }
  }
  assert.match(storeSource, /writeInvoiceWithLifecycle/);
  assert.match(syncSource, /writeInvoiceWithLifecycle/);
  assert.match(storeSource, /WHEN EXCLUDED\.amount_ex_gst IS NULL THEN platform\.invoices\.amount_ex_gst/);
  assert.match(syncSource, /WHEN EXCLUDED\.amount_ex_gst IS NULL THEN platform\.invoices\.amount_ex_gst/);
  const atomic = readFileSync(new URL("../db/migrations/066_invoice_lifecycle_atomic_write.sql", import.meta.url), "utf8");
  assert.match(atomic, /WHEN v_amount IS NULL THEN amount_ex_gst/);
  assert.doesNotMatch(atomic, /document_amount_cache/);
});

test("NULL amounts stay NULL and verified non-null amounts survive a later empty sync", async () => {
  assert.equal(preserveVerifiedAmount(null, null), null);
  assert.equal(preserveVerifiedAmount(null, ""), null);
  assert.notEqual(preserveVerifiedAmount(null, null), 0);
  assert.equal(preserveVerifiedAmount("55.10", null), "55.10");

  const db = await openIsolatedPg();
  const query = db.query;
  try {
  await upsertInvoice(query, {
    notionId: "inv-amount",
    business: "emoro",
    invoiceNumber: "EMB_INV_0099",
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
    amountExGst: "55.10",
    createdAt: "",
    documents: [],
  });
  await upsertInvoice(query, {
    notionId: "inv-amount",
    business: "emoro",
    invoiceNumber: "EMB_INV_0099",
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
  const kept = await query<{ amount_ex_gst: string | null }>(
    `SELECT amount_ex_gst FROM platform.invoices WHERE notion_id = 'inv-amount'`,
  );
  assert.equal(Number(kept[0]?.amount_ex_gst), 55.1);

  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
     VALUES ('inv-null', 'emoro', 'EMB_INV_0100', 'Draft', NULL)`,
  );
  await applyInvoiceLifecycleBackfill(query, "amount-boundary");
  const empty = await query<{ amount_ex_gst: string | null }>(
    `SELECT amount_ex_gst FROM platform.invoices WHERE notion_id = 'inv-null'`,
  );
  assert.equal(empty[0]?.amount_ex_gst, null);
  } finally {
    await db.close();
  }
});
