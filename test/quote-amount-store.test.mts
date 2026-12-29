import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { quotedAmountExFromDocument } from "@/lib/jobs-app/doc-amount";
import { applyLatestDocumentAmounts, clearDocumentAmountCache } from "@/lib/jobs-app/doc-amount-read";
import { persistQuoteDocumentAmounts, quoteKeepsDocumentAmount, useQuoteAmountStoreForTests } from "@/lib/jobs-app/quote-amount-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { upsertQuote } from "@/lib/platform/store";
import type { MappedQuote } from "@/lib/platform/map";

const after = "2026-12-10T01:11:09.704Z";
const before = "2026-12-06T03:00:00.000Z";
const calvinDoc = "1zMshNNl4ExnrDqPR1_qpS63hYXNeUpg0M1-ioObO0XA";

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, from: string, to: string) => value.split(from).join(to),
  });
  db.public.none(`CREATE TABLE platform.jobs (
    notion_id text PRIMARY KEY,
    amount_ex_gst numeric,
    notion_created_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.quotes (
    notion_id text PRIMARY KEY,
    business text,
    quote_number text,
    job_id text,
    property_id text,
    customer_id text,
    status text,
    pricing_type text,
    selected_option text,
    issue_date text,
    quoted_amount_ex_gst numeric,
    option_a_min numeric,
    option_a_max numeric,
    option_b_min numeric,
    option_b_max numeric,
    note text,
    notion_created_at timestamptz,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.documents (
    id text PRIMARY KEY,
    parent_kind text,
    parent_id text,
    label text,
    external_id text
  )`);
  db.public.none(`CREATE TABLE platform.document_amount_cache (
    file_id text PRIMARY KEY,
    modified_time text NOT NULL DEFAULT '',
    amount_inc text NOT NULL DEFAULT '',
    amount_ex text NOT NULL DEFAULT '',
    amount_note text NOT NULL DEFAULT '',
    source text NOT NULL DEFAULT '',
    checked_at timestamptz NOT NULL DEFAULT now()
  )`);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

async function seed(query: Query): Promise<void> {
  await query(`INSERT INTO platform.jobs (notion_id, amount_ex_gst, notion_created_at) VALUES
    ('43291037f9ca812aa160c198413b3d74', 300.00, $1),
    ('job-other', 110.00, $1),
    ('job-old', 200.00, $2)`, [after, before]);
  await query(`INSERT INTO platform.quotes (notion_id, business, quote_number, job_id, status, quoted_amount_ex_gst) VALUES
    ('43791037f9ca81c29a49dd24d8a51cf2', 'emoro', 'EMB_Q_0090', '43291037f9ca812aa160c198413b3d74', 'Quote Pending Approve', 300.00),
    ('quote-other', 'emoro', 'EMB_Q_0091', 'job-other', 'Draft', 100.00),
    ('quote-old', 'emoro', 'EMB_Q_0001', 'job-old', 'Draft', 200.00)`);
  await query(`INSERT INTO platform.documents (id, parent_kind, parent_id, label, external_id) VALUES
    ('43791037f9ca81c29a49dd24d8a51cf2:quote_doc', 'quote', '43791037f9ca81c29a49dd24d8a51cf2', 'quote_doc', $1),
    ('quote-other:quote_doc', 'quote', 'quote-other', 'quote_doc', 'other-doc'),
    ('quote-old:quote_doc', 'quote', 'quote-old', 'quote_doc', 'old-doc')`, [calvinDoc]);
}

test.afterEach(() => {
  useQuoteAmountStoreForTests(undefined);
  clearDocumentAmountCache();
});

test("including-GST document totals convert to excluding GST, and a stated ex-GST total is kept", () => {
  assert.equal(quotedAmountExFromDocument("480.00"), "436.36");
  assert.equal(quotedAmountExFromDocument("480.00", "436.36"), "436.36");
  assert.equal(quotedAmountExFromDocument("330.00"), "300.00");
  assert.equal((Number("436.36") * 1.1).toFixed(2), "480.00");
  const helper = readFileSync(new URL("../src/lib/jobs-app/quote-amount-store.ts", import.meta.url), "utf8");
  assert.match(helper, /testBranchId/);
  assert.match(helper, /productionBranchId/);
  assert.equal(helper.includes("enqueueNotionBackup"), false);
});

test("a changed quote document updates only that owned quote and matching job amount", async () => {
  const query = memoryQuery();
  await seed(query);
  useQuoteAmountStoreForTests({ query, branch: testBranchId });
  await persistQuoteDocumentAmounts([
    { id: "43791037f9ca81c29a49dd24d8a51cf2", jobId: "43291037f9ca812aa160c198413b3d74", docId: calvinDoc, amountInc: "480.00" },
    { id: "quote-old", jobId: "job-old", docId: "old-doc", amountInc: "480.00" },
  ]);
  const quotes = await query<{ notion_id: string; quoted_amount_ex_gst: string | number }>(
    `SELECT notion_id, quoted_amount_ex_gst FROM platform.quotes ORDER BY quote_number`,
  );
  const jobs = await query<{ notion_id: string; amount_ex_gst: string | number }>(
    `SELECT notion_id, amount_ex_gst FROM platform.jobs ORDER BY notion_id`,
  );
  assert.equal(Number(quotes.find((row) => row.notion_id === "43791037f9ca81c29a49dd24d8a51cf2")?.quoted_amount_ex_gst).toFixed(2), "436.36");
  assert.equal(Number(quotes.find((row) => row.notion_id === "quote-other")?.quoted_amount_ex_gst).toFixed(2), "100.00");
  assert.equal(Number(quotes.find((row) => row.notion_id === "quote-old")?.quoted_amount_ex_gst).toFixed(2), "200.00");
  assert.equal(Number(jobs.find((row) => row.notion_id === "43291037f9ca812aa160c198413b3d74")?.amount_ex_gst).toFixed(2), "436.36");
  assert.equal(Number(jobs.find((row) => row.notion_id === "job-other")?.amount_ex_gst).toFixed(2), "110.00");
  assert.equal(Number(jobs.find((row) => row.notion_id === "job-old")?.amount_ex_gst).toFixed(2), "200.00");
});

test("the production branch is refused and a later Notion copy cannot restore the older amount", async () => {
  const query = memoryQuery();
  await seed(query);
  useQuoteAmountStoreForTests({ query, branch: productionBranchId });
  await persistQuoteDocumentAmounts([
    { id: "43791037f9ca81c29a49dd24d8a51cf2", docId: calvinDoc, amountInc: "480.00" },
  ]);
  const refused = await query<{ quoted_amount_ex_gst: string | number }>(
    `SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id = '43791037f9ca81c29a49dd24d8a51cf2'`,
  );
  assert.equal(Number(refused[0]?.quoted_amount_ex_gst).toFixed(2), "300.00");

  useQuoteAmountStoreForTests({ query, branch: testBranchId });
  await persistQuoteDocumentAmounts([
    { pageId: "43791037f9ca81c29a49dd24d8a51cf2", docId: calvinDoc, amountInc: "480.00" },
  ]);
  await query(
    `INSERT INTO platform.document_amount_cache (file_id, amount_inc, amount_ex, source)
     VALUES ($1, '480.00', '', 'doc')`,
    [calvinDoc],
  );
  assert.equal(await quoteKeepsDocumentAmount(query, "43791037f9ca81c29a49dd24d8a51cf2"), true);
  const mapped: MappedQuote = {
    notionId: "43791037f9ca81c29a49dd24d8a51cf2",
    business: "emoro",
    quoteNumber: "EMB_Q_0090",
    jobId: "43291037f9ca812aa160c198413b3d74",
    propertyId: "",
    customerId: "",
    status: "Quote Pending Approve",
    pricingType: "One price",
    selectedOption: "",
    issueDate: "2026-12-17",
    quotedAmountExGst: "300",
    optionAMin: "",
    optionAMax: "",
    optionBMin: "",
    optionBMax: "",
    note: "",
    createdAt: after,
    documents: [],
  };
  await upsertQuote(query, mapped);
  const kept = await query<{ quoted_amount_ex_gst: string | number }>(
    `SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id = '43791037f9ca81c29a49dd24d8a51cf2'`,
  );
  assert.equal(Number(kept[0]?.quoted_amount_ex_gst).toFixed(2), "436.36");
});

test("reading the latest quote document saves the excluding-GST amount", async () => {
  const query = memoryQuery();
  await seed(query);
  useQuoteAmountStoreForTests({ query, branch: testBranchId });
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh";
  const rows = [{
    id: "43791037f9ca81c29a49dd24d8a51cf2",
    jobId: "43291037f9ca812aa160c198413b3d74",
    amountInc: "330.00",
    docId: calvinDoc,
    pdfUrl: "",
    amountNote: "",
  }];
  const fetchImpl = (async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "drive-token" });
    if (url.includes("fields=modifiedTime")) return Response.json({ modifiedTime: "2026-12-20T00:00:00.000Z" });
    if (url.includes("/export?")) return new Response("Window Covering Upgrade (3 windows)    $ 480 (Inc. GST)", { status: 200 });
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  await applyLatestDocumentAmounts(rows, fetchImpl);
  assert.equal(rows[0]?.amountInc, "480.00");
  const stored = await query<{ quoted_amount_ex_gst: string | number }>(
    `SELECT quoted_amount_ex_gst FROM platform.quotes WHERE quote_number = 'EMB_Q_0090'`,
  );
  assert.equal(Number(stored[0]?.quoted_amount_ex_gst).toFixed(2), "436.36");
});
