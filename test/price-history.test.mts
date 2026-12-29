import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {
  filterPriceHistory,
  listPriceHistoryEntries,
  matchPriceHistory,
  priceHistoryHint,
  priceHistoryStats,
  searchPriceHistory,
  usePriceHistoryQueryForTests,
  type PriceHistoryEntry,
} from "@/lib/jobs-app/price-history";

const migration = readFileSync(new URL("../db/migrations/048_price_history_entries.sql", import.meta.url), "utf8");
const billingMigration = readFileSync(new URL("../db/migrations/025_platform_billing.sql", import.meta.url), "utf8");
const statsMigration = readFileSync(new URL("../db/migrations/045_price_reference_stats.sql", import.meta.url), "utf8");

function sample(partial: Partial<PriceHistoryEntry> & Pick<PriceHistoryEntry, "entryKey" | "workType" | "amountIncGst">): PriceHistoryEntry {
  return {
    business: "emporo",
    sourceKind: "invoice",
    docNumber: partial.docNumber ?? partial.entryKey,
    docDate: partial.docDate ?? "2026-03-12",
    address: partial.address ?? "1 Test St",
    trade: partial.trade ?? "Plumbing",
    summary: partial.summary ?? "Replace mixer tap",
    amountExGst: partial.amountExGst ?? null,
    inStats: partial.inStats ?? true,
    needsCheck: partial.needsCheck ?? false,
    docUrl: partial.docUrl ?? "https://docs.google.com/document/d/doc-1",
    pdfUrl: partial.pdfUrl ?? "",
    searchText: partial.searchText ?? `${partial.workType} mixer tap`,
    ...partial,
  };
}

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

test.afterEach(() => {
  usePriceHistoryQueryForTests(undefined);
});

test("price history migration is additive and leaves older price tables alone", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.price_history_entries/);
  assert.match(migration, /entry_key TEXT PRIMARY KEY/);
  assert.match(migration, /price_history_entries_trade_work_type/);
  assert.match(migration, /br-soft-paper-a7pdzxfd/);
  assert.doesNotMatch(migration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.doesNotMatch(migration, /ALTER TABLE platform\.price_index/);
  assert.doesNotMatch(migration, /ALTER TABLE platform\.price_reference_stats/);
  assert.doesNotMatch(migration, /DROP TABLE|ALTER TABLE|DELETE FROM/);
  assert.match(billingMigration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.match(statsMigration, /platform\.price_reference_stats/);
});

test("history stats use in-stats amounts and a tap hint includes the latest document", () => {
  const rows = [
    sample({ entryKey: "a", workType: "Tap / mixer - repair or replace", amountIncGst: 200, docDate: "2026-01-01", docNumber: "INV-1" }),
    sample({ entryKey: "b", workType: "Tap / mixer - repair or replace", amountIncGst: 300, docDate: "2026-03-12", docNumber: "INV-2" }),
    sample({ entryKey: "c", workType: "Tap / mixer - repair or replace", amountIncGst: 900, inStats: false, docNumber: "INV-3" }),
    sample({ entryKey: "d", workType: "Tap / mixer - repair or replace", amountIncGst: null, docNumber: "INV-4" }),
    sample({ entryKey: "e", workType: "Toilet repair / replace", amountIncGst: 400, trade: "Plumbing", summary: "Toilet", searchText: "toilet" }),
  ];
  const stats = priceHistoryStats(rows.filter((row) => row.workType.startsWith("Tap")));
  assert.equal(stats.count, 2);
  assert.equal(stats.minIncGst, 200);
  assert.equal(stats.maxIncGst, 300);
  assert.equal(stats.medianIncGst, 250);
  const hint = matchPriceHistory("Replace the dripping kitchen mixer tap.", rows, "emporo");
  assert.equal(hint?.workType, "Tap / mixer - repair or replace");
  assert.equal(hint?.count, 2);
  assert.equal(hint?.latest?.docNumber, "INV-2");
  assert.equal(hint?.source, "history");
  assert.match(hint?.text ?? "", /does not change the amount you type/);
});

test("price history search filters text, trade, business, and source", () => {
  const rows = [
    sample({ entryKey: "a", workType: "Tap / mixer - repair or replace", amountIncGst: 200, business: "emporo", sourceKind: "invoice", address: "Richmond" }),
    sample({ entryKey: "b", workType: "Vanity replace / repair", amountIncGst: 800, business: "emoro", sourceKind: "quote", trade: "Carpentry", summary: "Vanity", searchText: "vanity", address: "Kew" }),
  ];
  assert.equal(filterPriceHistory(rows, { q: "richmond" }).length, 1);
  assert.equal(filterPriceHistory(rows, { trade: "Carpentry" })[0]?.entryKey, "b");
  assert.equal(filterPriceHistory(rows, { business: "emoro", sourceKind: "quote" }).length, 1);
  assert.equal(filterPriceHistory(rows, { workType: "Tap / mixer - repair or replace", business: "emoro" }).length, 0);
});

test("history helper reads the copy-branch table and falls back when it is missing", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.price_history_entries
      (entry_key, business, source_kind, doc_number, doc_date, address, trade, work_type, summary, amount_ex_gst, amount_inc_gst, in_stats, needs_check, doc_url, pdf_url, search_text)
     VALUES
      ('tap-1', 'emporo', 'invoice', 'EMP_INV_1', '2026-02-01', 'Richmond', 'Plumbing', 'Tap / mixer - repair or replace', 'Mixer tap', 200, 220, true, false, 'https://docs.google.com/document/d/tap-1', '', 'tap mixer richmond'),
      ('tap-2', 'emporo', 'quote', 'EMP_Q_2', '2026-04-01', 'Kew', 'Plumbing', 'Tap / mixer - repair or replace', 'Dripping tap', 250, 275, true, true, '', 'https://drive.google.com/file/d/tap-2/view', 'tap dripping kew')`,
  );
  const loaded = await listPriceHistoryEntries(query);
  assert.equal(loaded?.length, 2);
  const hint = await priceHistoryHint("Replace the dripping kitchen mixer tap.", "emporo", query);
  assert.equal(hint?.source, "history");
  assert.equal(hint?.count, 2);
  assert.equal(hint?.latest?.docNumber, "EMP_Q_2");
  const search = await searchPriceHistory({ q: "kew", business: "emporo" }, query);
  assert.equal(search.rows.length, 1);
  assert.equal(search.rows[0]?.needsCheck, true);
  assert.equal(search.trades.includes("Plumbing"), true);

  usePriceHistoryQueryForTests(null);
  const fallback = await priceHistoryHint("Replace the dripping kitchen mixer tap.", "emporo");
  assert.equal(fallback?.source, "snapshot");
  assert.equal(fallback?.workType, "Tap / mixer - repair or replace");
  const missing = await listPriceHistoryEntries(async () => {
    throw new Error("missing table");
  });
  assert.equal(missing, null);
});

test("library price endpoints and screens stay reference-only", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/library/route.ts", import.meta.url), "utf8");
  const hint = readFileSync(new URL("../src/components/jobs/price-hint.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/jobs/price-history-panel.tsx", import.meta.url), "utf8");
  const library = readFileSync(new URL("../src/components/jobs/library-desk.tsx", import.meta.url), "utf8");
  assert.match(route, /mode === "price-history"/);
  assert.match(route, /priceHistoryHint/);
  assert.match(route, /export async function GET/);
  assert.match(hint, /rel="noreferrer"/);
  assert.match(hint, /Open document/);
  assert.match(panel, /All work types/);
  assert.match(panel, /Needs check/);
  assert.match(library, /PriceHistoryPanel/);
  assert.equal(hint.includes("setAmount"), false);
});
