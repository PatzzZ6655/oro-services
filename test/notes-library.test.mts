import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {
  bathroomSeedSnippets,
  filterSnippets,
  insertSnippetNotes,
  insertSnippetText,
  seedSnippetRows,
} from "@/lib/jobs-app/notes-library";
import { matchPriceIndex, priceIndexSnapshot } from "@/lib/jobs-app/price-index";
import { platformWordingLibrary } from "@/lib/jobs-app/wording-library";
import { ensureLibrarySchema, listLibrarySnippets, listPriceIndex, saveLibrarySnippet } from "@/lib/platform/library/store";

const notesMigration = readFileSync(new URL("../db/migrations/044_notes_library_and_price_index.sql", import.meta.url), "utf8");
const priceMigration = readFileSync(new URL("../db/migrations/045_price_reference_stats.sql", import.meta.url), "utf8");
const billingMigration = readFileSync(new URL("../db/migrations/025_platform_billing.sql", import.meta.url), "utf8");

function memoryQuery(withOldPriceIndex = false): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `11111111-1111-4111-8111-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  if (withOldPriceIndex) {
    db.public.none(`CREATE TABLE IF NOT EXISTS platform.price_index (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source text,
      source_ref text,
      business text NULL,
      issued_on date,
      suburb text,
      trade text,
      job_type_id text,
      description_text text,
      amount_ex_gst numeric(12, 2),
      amount_basis text,
      labour_hours numeric,
      doc_ref text,
      parse_confidence text,
      reviewed boolean DEFAULT false,
      excluded boolean DEFAULT false,
      excluded_reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  for (const statement of sqlStatements(`${notesMigration}\n${priceMigration}`)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("the library migrations are additive and seed five bathroom notes plus 33 price rows", () => {
  assert.match(notesMigration, /platform\.notes_library/);
  assert.doesNotMatch(notesMigration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.match(priceMigration, /platform\.price_reference_stats/);
  assert.doesNotMatch(priceMigration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.doesNotMatch(`${notesMigration}\n${priceMigration}`, /DROP TABLE|ALTER TABLE|DELETE FROM/);
  assert.match(billingMigration, /CREATE TABLE IF NOT EXISTS platform\.price_index/);
  assert.equal(bathroomSeedSnippets.length, 5);
  assert.equal(priceIndexSnapshot.length, 33);
  assert.match(notesMigration, /AS 3740 waterproofing/);
  assert.match(notesMigration, /Apartment shared walls/);
  assert.match(notesMigration, /Historical and active moisture/);
});

test("snippet insert keeps existing note text", () => {
  assert.equal(insertSnippetText("Keep this.", "Add that."), "Keep this.\nAdd that.");
  assert.equal(insertSnippetText("Keep this.\nAdd that.", "Add that."), "Keep this.\nAdd that.");
  assert.deepEqual(insertSnippetNotes(["First note", "", ""], "Second note"), ["First note", "Second note", ""]);
  assert.deepEqual(insertSnippetNotes(["One", "Two", "Three"], "Four"), ["One", "Two", "Three\nFour"]);
});

test("snippet search filters by category and business", () => {
  const rows = [
    ...seedSnippetRows(),
    { id: "p1", kind: "clause" as const, business: "emporo" as const, category: "Gas", tags: ["gas"], title: "Gas", body: "Gas work is limited.", sourceNotionId: "", active: true, meta: {} },
  ];
  const bathroom = filterSnippets(rows, { category: "Bathroom leak / moisture", business: "emoro" });
  assert.equal(bathroom.length, 5);
  const gas = filterSnippets(rows, { query: "gas", business: "emoro" });
  assert.equal(gas.length, 0);
  const plumbing = filterSnippets(rows, { query: "gas", business: "emporo" });
  assert.equal(plumbing[0]?.title, "Gas");
});

test("price reference matches a tap repair and does not invent a hint for unrelated text", () => {
  const tap = matchPriceIndex("Replace the dripping kitchen mixer tap.", priceIndexSnapshot, "emporo");
  assert.equal(tap?.workType, "Tap / mixer - repair or replace");
  assert.equal(tap?.sampleCount, 9);
  assert.match(tap?.text ?? "", /average \$263\.29 ex GST/);
  assert.match(tap?.text ?? "", /does not change the amount you type/);
  assert.equal(matchPriceIndex("Hello there", priceIndexSnapshot), null);
});

test("the library store seeds notes and price rows, and can save a snippet", async () => {
  const query = memoryQuery();
  await ensureLibrarySchema(query);
  const notes = await listLibrarySnippets(query);
  assert.equal(notes.filter((row) => row.sourceNotionId.startsWith("seed:bathroom-")).length, 5);
  const prices = await listPriceIndex(query);
  assert.equal(prices.length, 33);
});

test("library schema setup leaves the older billing price_index table untouched", async () => {
  const query = memoryQuery(true);
  await ensureLibrarySchema(query);
  const oldRows = await query<Record<string, unknown>>(`SELECT * FROM platform.price_index LIMIT 1`);
  assert.equal(oldRows.length, 0);
  await query(`INSERT INTO platform.price_index (id, job_type_id, trade) VALUES ('11111111-1111-4111-8111-000000000099', 'tap', 'Plumbing')`);
  const kept = await query<{ job_type_id: string }>(`SELECT job_type_id FROM platform.price_index`);
  assert.equal(kept[0]?.job_type_id, "tap");
  await assert.rejects(() => query(`SELECT work_type FROM platform.price_index`));
  const prices = await listPriceIndex(query);
  assert.equal(prices.length, 33);
  const saved = await saveLibrarySnippet({
    kind: "note",
    business: "both",
    category: "Access",
    tags: ["keys"],
    title: "Keys returned",
    body: "Keys were returned to the agency.",
  }, query);
  assert.equal(saved?.title, "Keys returned");
  const again = await listLibrarySnippets(query);
  assert.equal(again.some((row) => row.title === "Keys returned"), true);
});

test("Draft with AI falls back to Notion when Neon has notes but no wording rows", async () => {
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const fetchImpl: typeof fetch = async (input) => {
    const source = String(input).includes("42091037-f9ca-8145-b1e0-000b3df98661") ? "wording" : "clauses";
    if (source === "wording") {
      return new Response(JSON.stringify({
        has_more: false,
        results: [{ properties: { "Invoice No": { title: [{ plain_text: "E2" }] }, Brand: { select: { name: "Emoro Building" } }, "Job Type": { select: { name: "tap / washer / leak repair" } }, "Primary Objective": { rich_text: [{ plain_text: "Replaced the kitchen tap washer." }] }, Quality: { select: { name: "Gold (Pat picked)" } } } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      has_more: false,
      results: [{ properties: { Clause: { title: [{ plain_text: "Keys" }] }, Text: { rich_text: [{ plain_text: "Keys were returned to the agency." }] }, "When to use": { rich_text: [{ plain_text: "keys" }] }, Version: { select: { name: "v1 current" } }, "Applies to": { multi_select: [{ name: "General" }, { name: "Emoro" }] } } }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const library = platformWordingLibrary(fetchImpl);
    const examples = await library.examples("emoro", { text: "The kitchen tap washer is leaking." });
    const clauses = await library.clauses("emoro", { text: "keys", invoiceType: "Final", document: "invoice" });
    assert.equal(examples[0]?.invoiceNo, "E2");
    assert.deepEqual(clauses.map((row) => row.title), ["Keys"]);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});

test("quote and invoice editors can insert a snippet, and the desktop list links to the library", () => {
  const quote = readFileSync(new URL("../src/components/jobs/quote-wizard.tsx", import.meta.url), "utf8");
  const invoice = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const library = readFileSync(new URL("../src/components/jobs/library-desk.tsx", import.meta.url), "utf8");
  const quoteRoute = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  assert.match(quote, /SnippetPicker/);
  assert.match(quote, /PriceHintLine/);
  assert.match(invoice, /SnippetPicker/);
  assert.match(invoice, /PriceHintLine/);
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  assert.match(nav, /\/jobs\/library/);
  assert.match(desk, /WorkspaceFrame/);
  assert.match(library, /min-\[1100px\]:hidden/);
  assert.match(library, /Archive/);
  assert.match(quoteRoute, /platformWordingLibrary/);
});
