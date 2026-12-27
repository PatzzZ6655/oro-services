import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  invoiceExcludedFromAutomatedChasing,
  isKnownLegacyInvoiceStatus,
  mapLegacyInvoiceStatus,
  pendingReviewKeepsStorageDefaults,
} from "@/lib/platform/invoices/lifecycle-map";

const migration = readFileSync(new URL("../db/migrations/064_invoice_lifecycle_backfill_audit.sql", import.meta.url), "utf8");
const lifecycle056 = readFileSync(new URL("../db/migrations/056_email_outbox_invoice_lifecycle.sql", import.meta.url), "utf8");
const migrateSource = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");

test("historical auto-mapped statuses keep issued sent unpaid or paid semantics", () => {
  assert.deepEqual(
    pick(mapLegacyInvoiceStatus("Draft")),
    { reviewState: "auto_mapped", documentStatus: "draft", deliveryStatus: "not_sent", paymentStatus: "unpaid", mappingRule: "draft" },
  );
  assert.equal(mapLegacyInvoiceStatus("Sent (Deposit Tax Invoice)").paymentStatus, "unpaid");
  assert.equal(mapLegacyInvoiceStatus("Send (Stage 1 Tax Invoice)").deliveryStatus, "sent");
  assert.equal(mapLegacyInvoiceStatus("Send (Stage 1 Tax Invoice)").mappingRule, "legacy_sent");
  assert.equal(mapLegacyInvoiceStatus("Send (Stage 2 Tax Invoice)").documentStatus, "issued");
  assert.equal(mapLegacyInvoiceStatus("Sent (Final Tax Invoice)").reviewState, "auto_mapped");
  assert.equal(mapLegacyInvoiceStatus("Overdue").paymentStatus, "unpaid");
  assert.equal(mapLegacyInvoiceStatus("Paid (Final)", "2026-11-02").paymentStatus, "paid");
  assert.equal(mapLegacyInvoiceStatus("Paid (Final)", "2026-11-02").paidAt, null);
  assert.equal(mapLegacyInvoiceStatus("Paid (Final)", "2026-11-02").paidDatePrecision, "date_only");
  assert.equal(mapLegacyInvoiceStatus("Bad Debt").paymentStatus, "written_off");
  assert.equal(mapLegacyInvoiceStatus("Sent").mappingRule, "bare_sent");
});

test("Draft Send and Ready labels stay legacy semantics and are not outbox or provider proof", () => {
  const draftSend = mapLegacyInvoiceStatus("Draft Send");
  assert.equal(draftSend.documentStatus, "draft");
  assert.equal(draftSend.deliveryStatus, "queued_undo");
  assert.equal(draftSend.legacyDeliverySemantic, "draft_send_label");
  assert.equal(draftSend.outboxQueuedProven, false);
  assert.equal(draftSend.providerDeliveryProven, false);

  for (const status of [
    "Ready to send (Deposit)_Webhook",
    "Ready ro send (Stage 1)",
    "Ready to send (Stage 2)",
    "Ready to send (Final)",
  ]) {
    const mapped = mapLegacyInvoiceStatus(status);
    assert.equal(mapped.documentStatus, "issued");
    assert.equal(mapped.deliveryStatus, "not_sent");
    assert.equal(mapped.legacyDeliverySemantic, "ready_label");
    assert.equal(mapped.providerDeliveryProven, false);
    assert.equal(mapped.outboxQueuedProven, false);
  }
});

test("the six pending-review classes and unknown values stay pending_manual_review", () => {
  for (const status of ["Paid (Deposit)", "Paid (Deposit)_Webhook", "Paid (Stage 1)", "Paid (Stage 2)"]) {
    const mapped = mapLegacyInvoiceStatus(status, "");
    assert.equal(mapped.reviewState, "pending_manual_review");
    assert.equal(mapped.mappingRule, "paid_without_paid_date");
    assert.equal(pendingReviewKeepsStorageDefaults(mapped), true);
    assert.equal(mapped.paidAt, null);
    assert.equal(mapped.chaseExcluded, true);
  }
  assert.equal(mapLegacyInvoiceStatus("Paid (Stage 1)", "2026-10-01").reviewState, "auto_mapped");
  assert.equal(mapLegacyInvoiceStatus("Refund").reviewState, "pending_manual_review");
  assert.equal(mapLegacyInvoiceStatus("").reviewState, "pending_manual_review");
  assert.equal(mapLegacyInvoiceStatus(null).mappingRule, "null_status");
  assert.equal(mapLegacyInvoiceStatus("Combined").mappingRule, "combined_unconfirmed");
  assert.equal(mapLegacyInvoiceStatus("Something Else").mappingRule, "unknown_status");
  assert.equal(isKnownLegacyInvoiceStatus("Something Else"), false);
});

test("pending and unknown statuses are excluded from automated chasing even without review tables", () => {
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Refund" }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "", invoicePresent: true }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: null, invoicePresent: true }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "" }), false);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Paid (Stage 1)", paidDate: "" }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Mystery" }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Sent (Final Tax Invoice)", reviewState: "pending_manual_review" }), true);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Sent (Final Tax Invoice)" }), false);
  assert.equal(invoiceExcludedFromAutomatedChasing({ status: "Overdue" }), false);
});

test("064 adds audit and review tables without DROP, seed rows, or 056 edits", () => {
  const names = readdirSync(new URL("../db/migrations/", import.meta.url));
  assert.equal(names.includes("064_invoice_lifecycle_backfill_audit.sql"), true);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.invoice_lifecycle_backfill_audit/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.invoice_lifecycle_review/);
  assert.match(migration, /pending_manual_review/);
  assert.match(migration, /lifecycle_version/);
  assert.match(migration, /legacy_status_seen/);
  assert.match(migration, /paid_date_precision/);
  assert.match(migration, /append-only/);
  assert.match(migration, /never production/);
  assert.match(migration, /does not apply it to Neon/);
  assert.doesNotMatch(migration, /\bDROP\b/i);
  assert.doesNotMatch(migration, /INSERT INTO/i);
  assert.doesNotMatch(migration, /UPDATE platform\.invoices/i);
  assert.match(lifecycle056, /document_status text NOT NULL DEFAULT 'draft'/);
  assert.doesNotMatch(lifecycle056, /invoice_lifecycle_backfill_audit/);
});

test("auto-migration list excludes 055-064 and the new audit migration", () => {
  const filesBlock = migrateSource.match(/const files = \[([\s\S]*?)\];/);
  assert.ok(filesBlock);
  const listed = [...filesBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  for (const name of [
    "055_service_catalogue.sql",
    "056_email_outbox_invoice_lifecycle.sql",
    "057_online_quotations.sql",
    "058_booking_cards.sql",
    "059_plumbing_reports.sql",
    "060_workbench_intelligence.sql",
    "061_document_sweep_register.sql",
    "062_document_sweep_executions.sql",
    "063_schema_migration_ledger.sql",
    "064_invoice_lifecycle_backfill_audit.sql",
  ]) {
    assert.equal(listed.includes(name), false, `${name} must not be auto-migrated`);
    assert.equal(migrateSource.includes(name), false);
  }
});

function pick(mapping: ReturnType<typeof mapLegacyInvoiceStatus>) {
  return {
    reviewState: mapping.reviewState,
    documentStatus: mapping.documentStatus,
    deliveryStatus: mapping.deliveryStatus,
    paymentStatus: mapping.paymentStatus,
    mappingRule: mapping.mappingRule,
  };
}
