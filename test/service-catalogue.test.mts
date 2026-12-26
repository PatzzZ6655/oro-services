import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "pg-mem";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {
  defaultServiceCatalogue,
  dollarsToCents,
  getService,
  gstOnCents,
  listCatalogue,
  lookupWording,
  wordingByDocument,
} from "@/lib/platform/service-catalogue/index";

const migration = readFileSync(new URL("../db/migrations/055_service_catalogue.sql", import.meta.url), "utf8");
const billingMigration = readFileSync(new URL("../db/migrations/025_platform_billing.sql", import.meta.url), "utf8");
const historyMigration = readFileSync(new URL("../db/migrations/048_price_history_entries.sql", import.meta.url), "utf8");

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  for (const statement of sqlStatements(migration)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("service catalogue migration is additive and leaves older price tables alone", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.service_catalogue/);
  assert.match(migration, /service_id text PRIMARY KEY/);
  assert.match(migration, /org_id text NOT NULL DEFAULT 'oro'/);
  assert.match(migration, /business text NOT NULL CHECK \(business IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /trade_category text NOT NULL CHECK \(trade_category IN \('plumbing', 'handyman', 'specialist_partner'\)\)/);
  assert.match(migration, /price_list_wording/);
  assert.match(migration, /quotation_wording/);
  assert.match(migration, /tax_invoice_wording/);
  assert.match(migration, /gst_applicable boolean NOT NULL DEFAULT true/);
  assert.match(migration, /br-soft-paper-a7pdzxfd/);
  assert.match(migration, /never production/);
  assert.doesNotMatch(migration, /DROP TABLE|ALTER TABLE|DELETE FROM/);
  assert.doesNotMatch(migration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.doesNotMatch(migration, /ALTER TABLE platform\.price_history_entries/);
  assert.match(billingMigration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.match(historyMigration, /CREATE TABLE IF NOT EXISTS platform\.price_history_entries/);
});

test("the seeded catalogue covers handyman, plumbing, and the specialist leak-detection partner", async () => {
  const query = memoryQuery();
  const rows = await query<{ service_id: string; business: string; trade_category: string; org_id: string }>(
    "SELECT service_id, business, trade_category, org_id FROM platform.service_catalogue ORDER BY sort_order",
  );
  assert.equal(rows.length, defaultServiceCatalogue.length);
  assert.deepEqual(
    rows.map((row) => row.service_id),
    defaultServiceCatalogue.map((item) => item.serviceId),
  );
  assert.equal(rows.every((row) => row.org_id === "oro"), true);
  assert.equal(listCatalogue(defaultServiceCatalogue, { business: "emoro", tradeCategory: "handyman" }).length, 2);
  assert.equal(listCatalogue(defaultServiceCatalogue, { business: "emporo", tradeCategory: "plumbing" }).length, 3);
  const leak = getService("emp-partner-specialist-leak-detection");
  assert.equal(leak?.tradeCategory, "specialist_partner");
  assert.equal(leak?.billingUnit, "indicative_range");
  assert.equal(leak?.indicativeRangeMinExGstCents, 55000);
  assert.equal(leak?.indicativeRangeMaxExGstCents, 75000);
  assert.equal(leak?.gstApplicable, true);
});

test("per-document wording lookup returns distinct Price List, Quotation, and Tax Invoice text", () => {
  const wording = wordingByDocument("emp-plumb-unclog-waste-basin");
  assert.match(wording.price_list, /1-hour minimum \$300\.00 ex GST/);
  assert.match(wording.quotation, /Attend to clear the blocked waste/);
  assert.equal(wording.tax_invoice, "Unclogging Waste & Basin Drain with O-Ring Replacement (1-hr Minimum)");
  assert.notEqual(wording.price_list, wording.quotation);
  assert.notEqual(wording.quotation, wording.tax_invoice);
  assert.equal(
    lookupWording("emb-handy-general-labour", "price_list").includes("$80.00 per hour ex GST"),
    true,
  );
  assert.equal(
    lookupWording("emp-partner-specialist-leak-detection", "quotation").includes("$550.00–$750.00 ex GST"),
    true,
  );
});

test("GST uses integer cents and matches the existing 10 percent invoice rounding", () => {
  assert.equal(gstOnCents(36000), 3600);
  assert.equal(gstOnCents(1), 0);
  assert.equal(gstOnCents(5), 1);
  assert.equal(gstOnCents(15), 2);
  assert.equal(dollarsToCents("10.10"), 1010);
  assert.equal(dollarsToCents("0.01"), 1);
  assert.equal(gstOnCents(1010), 101);
});
