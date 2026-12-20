import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "pg-mem";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { melbourneCreatedDay, ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { neonOwnsJob, chooseDeskJobs, applyCutoffDeskDocs, applyCutoffDocList, keepNeonOwnedDeskDocs, keepNeonOwnedDocList, mergeTodayRowsByCutoff, neonDocList, loadNeonDeskDocs } from "@/lib/platform/cutover/source";
import { mergeDocListRows, type BillingDocListRow } from "@/lib/jobs-app/doc-list";
import { backupSkipReason } from "@/lib/platform/cutover/skip";
import { enqueueNotionBackup, listPendingBackups } from "@/lib/platform/cutover/outbox";
import { runNotionBackup } from "@/lib/platform/cutover/backup";
import { neonPrimaryOn, notionBackupOn } from "@/lib/platform/cutover/flags";
import { runCopySync, type SyncSource } from "@/lib/platform/sync/copy";
import { testBranchId } from "@/lib/platform/automations/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { DeskDoc } from "@/lib/jobs-app/desk-list";
import type { DocListRow } from "@/lib/jobs-app/doc-list";

const migration = readFileSync(new URL("../db/migrations/046_notion_backup_outbox.sql", import.meta.url), "utf8");
const before = "2026-12-06T03:00:00.000Z";
const onDay = "2026-12-07T12:59:59.000Z";
const after = "2026-12-07T13:00:00.000Z";
const flagsOff = {};
const flagsOn = { PLATFORM_NEON_PRIMARY: "1" };

function job(id: string, createdAt: string, title: string): SmsOpenJob {
  return { business: "emoro", jobId: id, title, address: title, status: "New Work Order", scheduled: "", createdAt };
}

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `11111111-1111-4111-8111-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  db.public.none(`CREATE TABLE platform.jobs (
    notion_id text PRIMARY KEY,
    business text NOT NULL,
    title text,
    address text,
    status text,
    status_raw text,
    description text,
    scheduled_at text,
    scheduled_end text,
    departed_at text,
    completed_at text,
    notion_created_at timestamptz,
    inactive boolean DEFAULT false,
    edited_at timestamptz,
    google_calendar_event_id text,
    priority text,
    contact_state text
  )`);
  db.public.none(`CREATE TABLE platform.quotes (
    notion_id text PRIMARY KEY,
    business text,
    quote_number text,
    job_id text,
    customer_id text,
    status text,
    pricing_type text,
    issue_date text,
    quoted_amount_ex_gst numeric,
    notion_created_at timestamptz,
    inactive boolean DEFAULT false,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.invoices (
    notion_id text PRIMARY KEY,
    business text,
    invoice_number text,
    job_id text,
    customer_id text,
    status text,
    invoice_type text,
    issue_date text,
    paid_date text,
    amount_ex_gst numeric,
    notion_created_at timestamptz,
    inactive boolean DEFAULT false,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.contacts (notion_id text PRIMARY KEY, name text, email text)`);
  db.public.none(`CREATE TABLE platform.documents (
    id text PRIMARY KEY,
    business text,
    parent_kind text,
    parent_id text,
    label text,
    external_id text,
    url text,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.job_visits (
    id text PRIMARY KEY,
    job_id text,
    position integer,
    visit_date text,
    visit_time text,
    place text,
    event_id text,
    inactive boolean DEFAULT false
  )`);
  db.public.none(`CREATE TABLE platform.billing_docs (
    id text PRIMARY KEY,
    kind text,
    business text,
    job_id text,
    number text,
    note text,
    sections jsonb,
    due_date date,
    valid_until date,
    created_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.sync_state (
    id text PRIMARY KEY,
    watermark timestamptz NOT NULL,
    source_index integer NOT NULL,
    start_cursor text NOT NULL DEFAULT '',
    cycle_start timestamptz NOT NULL
  )`);
  for (const statement of sqlStatements(migration)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("the cutoff uses the Melbourne calendar day, and a missing creation time stays on Notion", () => {
  assert.equal(melbourneCreatedDay(before), "2026-12-06");
  assert.equal(melbourneCreatedDay("2026-12-07"), "2026-12-07");
  assert.equal(melbourneCreatedDay(onDay), "2026-12-07");
  assert.equal(melbourneCreatedDay(after), "2026-12-08");
  assert.equal(ownDatabaseForCreatedAt(before), false);
  assert.equal(ownDatabaseForCreatedAt("2026-12-07"), false);
  assert.equal(ownDatabaseForCreatedAt(onDay), false);
  assert.equal(ownDatabaseForCreatedAt(after), true);
  assert.equal(ownDatabaseForCreatedAt("2026-12-08"), true);
  assert.equal(ownDatabaseForCreatedAt(""), false);
  assert.equal(ownDatabaseForCreatedAt("not-a-date"), false);
  assert.equal(ownDatabaseForCreatedAt(null), false);
});

test("while the cutover flags are off, Neon is not the source even after the cutoff", () => {
  assert.equal(neonPrimaryOn(flagsOff), false);
  assert.equal(notionBackupOn(flagsOff), false);
  assert.equal(neonOwnsJob(after, flagsOff), false);
  assert.equal(neonOwnsJob(after, { PLATFORM_NEON_PRIMARY: "true" }), false);
  assert.equal(neonOwnsJob(before, flagsOn), false);
  assert.equal(neonOwnsJob(onDay, flagsOn), false);
  assert.equal(neonOwnsJob(after, flagsOn), true);
  assert.equal(neonOwnsJob("", flagsOn), false);
});

test("desk jobs, today's jobs, and list amounts follow the job creation day only when the flag is on", () => {
  const notionJobs = [job("old", before, "Old Notion"), job("same-day", onDay, "Cutoff Notion"), job("new", after, "New Notion")];
  const neonJobs = [job("old", before, "Old Neon"), job("same-day", onDay, "Cutoff Neon copy"), job("new", after, "New Neon")];
  assert.deepEqual(chooseDeskJobs(notionJobs, neonJobs, flagsOff).map((row) => row.title), ["Old Notion", "Cutoff Notion", "New Notion"]);
  assert.deepEqual(chooseDeskJobs(notionJobs, neonJobs, flagsOn).map((row) => row.title), ["Old Notion", "Cutoff Notion", "New Neon"]);

  const notionToday = [
    { id: "old", createdAt: before, title: "Old Notion" },
    { id: "same-day", createdAt: onDay, title: "Cutoff Notion" },
    { id: "new", createdAt: after, title: "New Notion" },
  ];
  const neonToday = [
    { id: "old", createdAt: before, title: "Old Neon" },
    { id: "same-day", createdAt: onDay, title: "Cutoff Neon copy" },
    { id: "new", createdAt: after, title: "New Neon" },
  ];
  assert.deepEqual(mergeTodayRowsByCutoff(neonToday, notionToday, flagsOff).map((row) => row.title).sort(), ["Cutoff Neon copy", "New Neon", "Old Neon"]);
  assert.deepEqual(mergeTodayRowsByCutoff(neonToday, notionToday, flagsOn).map((row) => row.title).sort(), ["Cutoff Notion", "New Neon", "Old Notion"]);

  const createdByJob = new Map([["old", before], ["sameday", onDay], ["new", after]]);
  const notionQuotes: DeskDoc[] = [
    { pageId: "q-old", jobId: "old", number: "EMB_Q_0001", docId: "", pdfUrl: "", amountInc: "110.00" },
    { pageId: "q-day", jobId: "same-day", number: "EMB_Q_0002", docId: "", pdfUrl: "", amountInc: "220.00" },
    { pageId: "q-new", jobId: "new", number: "EMB_Q_0090", docId: "", pdfUrl: "", amountInc: "330.00" },
  ];
  const neonQuotes: DeskDoc[] = [
    { pageId: "q-old", jobId: "old", number: "EMB_Q_0001", docId: "", pdfUrl: "", amountInc: "999.00" },
    { pageId: "q-day", jobId: "same-day", number: "EMB_Q_0002", docId: "", pdfUrl: "", amountInc: "999.00" },
    { pageId: "q-new", jobId: "new", number: "EMB_Q_0090", docId: "", pdfUrl: "", amountInc: "480.00" },
  ];
  assert.deepEqual(applyCutoffDeskDocs(notionQuotes, neonQuotes, createdByJob, flagsOff).map((row) => row.amountInc), ["110.00", "220.00", "330.00"]);
  assert.deepEqual(applyCutoffDeskDocs(notionQuotes, neonQuotes, createdByJob, flagsOn).map((row) => row.amountInc), ["110.00", "220.00", "480.00"]);

  const notionList: DocListRow[] = notionQuotes.map((row) => ({
    id: row.pageId,
    kind: "quote",
    business: "emoro",
    jobId: row.jobId,
    number: row.number,
    address: "",
    title: row.number,
    status: "Sent",
    chip: "Sent",
    amountInc: row.amountInc ?? "",
    dueOn: "",
    createdAt: "",
    docId: "",
    pdfUrl: "",
    notionUrl: "",
    invoiceType: "",
    sent: true,
    paidAt: "",
  }));
  const neonList: DocListRow[] = neonQuotes.map((row) => ({
    ...notionList[0]!,
    id: row.pageId,
    jobId: row.jobId,
    number: row.number,
    title: row.number,
    amountInc: row.amountInc ?? "",
  }));
  assert.deepEqual(applyCutoffDocList(notionList, neonList, createdByJob, flagsOff).map((row) => row.amountInc), ["110.00", "220.00", "330.00"]);
  assert.deepEqual(applyCutoffDocList(notionList, neonList, createdByJob, flagsOn).map((row) => row.amountInc), ["110.00", "220.00", "480.00"]);
});

test("post-cutoff quotes and invoices are shown from the own-database row as a whole, including an empty amount", () => {
  const createdByJob = new Map([["old", before], ["sameday", onDay], ["new", after]]);
  const notionQuote: DeskDoc = {
    pageId: "notion-quote",
    jobId: "new",
    number: "EMB_Q_0090",
    docId: "notion-doc",
    pdfUrl: "https://drive.google.com/file/d/notion-pdf/view",
    amountInc: "330.00",
    docStatus: "Quote Sent_Webhook",
    customer: "Notion customer",
  };
  const neonQuote: DeskDoc = {
    pageId: "neon-quote",
    jobId: "new",
    number: "EMB_Q_0090",
    docId: "neon-doc",
    pdfUrl: "https://drive.google.com/file/d/neon-pdf/view",
    amountInc: "",
    docStatus: "Quote Pending Approve",
    customer: "Neon customer",
  };
  const oldNotion: DeskDoc = { pageId: "old-quote", jobId: "old", number: "EMB_Q_0001", docId: "old-doc", pdfUrl: "", amountInc: "110.00", docStatus: "Sent" };
  const oldNeon: DeskDoc = { pageId: "old-neon", jobId: "old", number: "EMB_Q_0001", docId: "neon-old", pdfUrl: "", amountInc: "999.00", docStatus: "Draft" };
  assert.deepEqual(applyCutoffDeskDocs([oldNotion, notionQuote], [oldNeon, neonQuote], createdByJob, flagsOff), [oldNotion, notionQuote]);
  const desk = applyCutoffDeskDocs([oldNotion, notionQuote], [oldNeon, neonQuote], createdByJob, flagsOn);
  assert.deepEqual(desk[0], oldNotion);
  assert.deepEqual(desk[1], neonQuote);
  assert.equal(desk[1]?.amountInc, "");

  const filledDesk = keepNeonOwnedDeskDocs(
    desk.map((row) => ({ ...row, amountInc: row.amountInc || "480.00", amountNote: "from PDF" })),
    [oldNeon, neonQuote],
    createdByJob,
    flagsOn,
  );
  assert.equal(filledDesk[1]?.amountInc, "");
  assert.equal(filledDesk[1]?.amountNote, undefined);
  assert.equal(filledDesk[1]?.docId, "neon-doc");
  assert.equal(filledDesk[0]?.amountInc, "110.00");

  const notionInvoice: DocListRow = {
    id: "notion-inv",
    kind: "invoice",
    business: "emoro",
    jobId: "new",
    number: "EMB_INV_0201",
    address: "Notion address",
    title: "EMB_INV_0201",
    status: "Sent (Final Tax Invoice)",
    chip: "Sent",
    amountInc: "550.00",
    dueOn: "2026-12-30",
    createdAt: after,
    docId: "notion-inv-doc",
    pdfUrl: "https://example.com/notion.pdf",
    notionUrl: "https://www.notion.so/notion-inv",
    invoiceType: "final",
    sent: true,
    paidAt: "",
  };
  const neonInvoice: DocListRow = {
    ...notionInvoice,
    id: "neon-inv",
    address: "Neon address",
    status: "Draft",
    chip: "Draft",
    amountInc: "",
    dueOn: "2026-12-28",
    docId: "neon-inv-doc",
    pdfUrl: "",
    sent: false,
  };
  const listed = applyCutoffDocList([notionInvoice], [neonInvoice], createdByJob, flagsOn);
  assert.deepEqual(listed, [neonInvoice]);
  const billing: BillingDocListRow[] = [{
    id: "bill-1",
    kind: "invoice",
    business: "emoro",
    jobId: "new",
    number: "EMB_INV_0201",
    address: "Billing address",
    amountInc: "480.00",
    dueOn: "2026-12-31",
    createdAt: after,
    docId: "bill-doc",
    pdfUrl: "https://example.com/bill.pdf",
    invoiceType: "final",
    sent: true,
    paidAt: "",
    status: "issued",
  }];
  const merged = mergeDocListRows(listed, billing);
  assert.equal(merged[0]?.amountInc, "480.00");
  const kept = keepNeonOwnedDocList(merged.map((row) => ({ ...row, amountInc: row.amountInc || "480.00", amountNote: "from PDF" })), [neonInvoice], createdByJob, flagsOn);
  assert.equal(kept[0]?.amountInc, "");
  assert.equal(kept[0]?.address, "Neon address");
  assert.equal(kept[0]?.docId, "neon-inv-doc");
  assert.equal(kept[0]?.status, "Draft");
  assert.equal(kept[0]?.dueOn, "2026-12-28");
  assert.equal(kept[0]?.amountNote, undefined);

  const missingNeon = applyCutoffDocList([notionInvoice], [], createdByJob, flagsOn);
  assert.deepEqual(missingNeon, [notionInvoice]);
  assert.deepEqual(applyCutoffDocList([notionInvoice], [neonInvoice], createdByJob, flagsOff), [notionInvoice]);
});

test("post-cutoff quote and invoice lists keep the due date stored in the own database", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, notion_created_at)
     VALUES ('job-new', 'emoro', 'Calvin', 'Unit 2/17 Calvin Cr', $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.quotes (notion_id, business, quote_number, job_id, status, quoted_amount_ex_gst, notion_created_at)
     VALUES ('quote-new', 'emoro', 'EMB_Q_0090', 'job-new', 'Quote Pending Approve', NULL, $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, notion_created_at)
     VALUES ('inv-new', 'emoro', 'EMB_INV_0201', 'job-new', 'Draft', 'Final', NULL, $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.billing_docs (id, kind, business, job_id, number, sections, due_date, valid_until, created_at)
     VALUES
       ('bill-quote', 'quote', 'emoro', 'job-new', 'EMB_Q_0090', '{"dueDate":"2026-12-31"}'::jsonb, NULL, '2026-12-30', $1),
       ('bill-inv', 'invoice', 'emoro', 'job-new', 'EMB_INV_0201', '{}'::jsonb, '2026-12-28', NULL, $1)`,
    [after],
  );

  const quotes = await neonDocList("quote", "emoro", query);
  const invoices = await neonDocList("invoice", "emoro", query);
  assert.equal(quotes[0]?.dueOn, "2026-12-31");
  assert.equal(invoices[0]?.dueOn, "2026-12-28");
  assert.equal(quotes[0]?.amountInc, "");
  assert.equal(invoices[0]?.amountInc, "");

  const deskInvoices = await loadNeonDeskDocs("emoro", "invoice", query);
  assert.equal(deskInvoices[0]?.dueOn, "2026-12-28");

  const createdByJob = new Map([["jobnew", after]]);
  const notionQuote: DocListRow = {
    ...(quotes[0] as DocListRow),
    dueOn: "2026-12-01",
    amountInc: "330.00",
    address: "Notion address",
  };
  const listed = applyCutoffDocList([notionQuote], quotes, createdByJob, flagsOn);
  assert.equal(listed[0]?.dueOn, "2026-12-31");
  const billing: BillingDocListRow[] = [{
    id: "bill-quote",
    kind: "quote",
    business: "emoro",
    jobId: "job-new",
    number: "EMB_Q_0090",
    address: "Billing address",
    amountInc: "480.00",
    dueOn: "2026-12-15",
    createdAt: after,
    docId: "",
    pdfUrl: "",
    invoiceType: "",
    sent: false,
    paidAt: "",
    status: "draft",
  }];
  const merged = mergeDocListRows(listed, billing);
  assert.equal(merged[0]?.amountInc, "480.00");
  const kept = keepNeonOwnedDocList(
    merged.map((row) => ({ ...row, amountInc: row.amountInc || "480.00", amountNote: "from PDF", dueOn: row.dueOn || "2026-12-15" })),
    quotes,
    createdByJob,
    flagsOn,
  );
  assert.equal(kept[0]?.dueOn, "2026-12-31");
  assert.equal(kept[0]?.amountInc, "");

  const notionInvoice: DocListRow = { ...(invoices[0] as DocListRow), dueOn: "2026-12-01", amountInc: "550.00" };
  const invoiceListed = applyCutoffDocList([notionInvoice], invoices, createdByJob, flagsOn);
  const invoiceKept = keepNeonOwnedDocList(
    mergeDocListRows(invoiceListed, [{ ...billing[0]!, kind: "invoice", number: "EMB_INV_0201", dueOn: "2026-12-15" }]),
    invoices,
    createdByJob,
    flagsOn,
  );
  assert.equal(invoiceKept[0]?.dueOn, "2026-12-28");
  assert.equal(invoiceKept[0]?.amountInc, "");
});

test("backup still skips locked records, and recent real jobs can queue while the test-only guard stays on", () => {
  const guard = { PLATFORM_TEST_ONLY_JOBS: "1" };
  assert.equal(backupSkipReason({ title: "Real job", phone: "0411111111", createdAt: before }, guard), "not-test-job");
  assert.equal(backupSkipReason({ title: "Real job", phone: "0411111111", createdAt: onDay }, guard), "not-test-job");
  assert.equal(backupSkipReason({ title: "Real job", phone: "0411111111", createdAt: after }, guard), "");
  assert.equal(backupSkipReason({ title: "Real job", phone: "0411111111" }, guard), "not-test-job");
  assert.equal(backupSkipReason({ number: "EMB_Q_0064", createdAt: after }, guard), "locked-quote");
  assert.equal(backupSkipReason({ number: "TEST_Q_S002", createdAt: after }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-quote");
  assert.equal(backupSkipReason({ title: "Signature - Emoro", createdAt: after }, guard), "signature");
  assert.equal(backupSkipReason({ title: "TEST LUM-80 depart B", createdAt: after }, guard), "locked-test-visit");
  assert.equal(backupSkipReason({ address: "12 Burgundy Dr", createdAt: after }, guard), "locked-property");
  assert.equal(backupSkipReason({ title: "Sharon White", createdAt: after }, guard), "locked-property");
  assert.equal(backupSkipReason({ number: "EMB_INV_0015", createdAt: after }, guard), "locked-invoice");
  assert.equal(backupSkipReason({ number: "EMB_INV_0069", createdAt: after }, guard), "locked-invoice");
  assert.equal(backupSkipReason({ number: "EMB_INV_0156", createdAt: after }, guard), "locked-invoice");
});

test("after the cutoff the backup writes Neon changes to Notion, and the backup flag still has to be on", async () => {
  const query = memoryQuery();
  const queued = await enqueueNotionBackup({
    kind: "job",
    notionId: "recent-real",
    payload: { properties: { Status: { select: { name: "Quoting" } } } },
    subject: { title: "Calvin Cr", address: "Unit 2/17 Calvin Cr", phone: "0411111111", createdAt: after },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  assert.equal(queued.queued, true);
  const pending = await listPendingBackups(query);
  assert.equal(pending[0]?.payload.createdAt, after);

  let calls = 0;
  const held = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(held.dryRun, true);
  assert.equal(held.wrote, false);
  assert.equal(calls, 0);

  const bodies: string[] = [];
  const wrote = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(wrote.done, 1);
  assert.equal(wrote.wrote, true);
  assert.match(bodies[0] ?? "", /Quoting/);
});

test("Notion copy leaves an existing post-cutoff Neon job alone only when the primary flag is on", async () => {
  const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };
  const page = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    created_time: after,
    properties: {
      Job: { title: [{ plain_text: "Notion title" }] },
      Status: { select: { name: "In Progress" } },
      "Scheduled Date": { date: { start: "2026-12-09T09:00:00+11:00" } },
      "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "1 Test St" }] }] } },
    },
  };
  const fetchImpl = (async () => Response.json({ results: [page], has_more: false, next_cursor: "" })) as typeof fetch;
  const previous = process.env.PLATFORM_NEON_PRIMARY;
  try {
    const openSql: string[] = [];
    const openQuery: Query = async (text) => {
      openSql.push(text);
      if (text.startsWith("SELECT")) return [];
      return [];
    };
    delete process.env.PLATFORM_NEON_PRIMARY;
    const open = await runCopySync({ dryRun: false, branch: testBranchId, query: openQuery, token: "token", hour: 10, fetchImpl, sources: [source] });
    assert.equal(open.body.ok, true);
    assert.equal(openSql.some((text) => text.startsWith("INSERT INTO platform.jobs")), true);

    const heldSql: string[] = [];
    const heldQuery: Query = async (text) => {
      heldSql.push(text);
      if (text.includes("FROM platform.jobs") && text.startsWith("SELECT")) return [{ notion_id: "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa" }] as never[];
      if (text.startsWith("SELECT")) return [];
      return [];
    };
    process.env.PLATFORM_NEON_PRIMARY = "1";
    const held = await runCopySync({ dryRun: false, branch: testBranchId, query: heldQuery, token: "token", hour: 10, fetchImpl, sources: [source] });
    assert.equal(held.body.ok, true);
    assert.equal(heldSql.some((text) => text.startsWith("INSERT INTO platform.jobs")), false);

    const sameDaySql: string[] = [];
    const sameDayQuery: Query = async (text) => {
      sameDaySql.push(text);
      if (text.startsWith("SELECT")) return [];
      return [];
    };
    const sameDayPage = { ...page, created_time: onDay };
    const sameDayFetch = (async () => Response.json({ results: [sameDayPage], has_more: false, next_cursor: "" })) as typeof fetch;
    const sameDay = await runCopySync({ dryRun: false, branch: testBranchId, query: sameDayQuery, token: "token", hour: 10, fetchImpl: sameDayFetch, sources: [source] });
    assert.equal(sameDay.body.ok, true);
    assert.equal(sameDaySql.some((text) => text.startsWith("INSERT INTO platform.jobs")), true);
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previous;
  }
});

test("job reads and writes stay on the flag, and the cutoff helper is what chooses Neon", () => {
  const jobRecord = readFileSync(new URL("../src/lib/jobs-app/job-record.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/app/jobs/api/desk/route.ts", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8");
  const today = readFileSync(new URL("../src/lib/jobs-app/jobs-today.ts", import.meta.url), "utf8");
  const copy = readFileSync(new URL("../src/lib/platform/sync/copy.ts", import.meta.url), "utf8");
  assert.match(jobRecord, /neonOwnsJob/);
  assert.match(desk, /chooseDeskJobs/);
  assert.match(docs, /applyCutoffDocList/);
  assert.match(docs, /keepNeonOwnedDocList/);
  assert.match(desk, /keepNeonOwnedDeskDocs/);
  assert.match(today, /mergeTodayRowsByCutoff/);
  assert.match(copy, /skipNeonOwnedCopy/);
  assert.equal(copy.includes("if (neonPrimary) input = { ...input, dryRun: true }"), false);
  const flags = readFileSync(new URL("../src/lib/platform/cutover/flags.ts", import.meta.url), "utf8");
  assert.equal(flags.includes("PLATFORM_AUTOMATION_LIVE"), false);
});
