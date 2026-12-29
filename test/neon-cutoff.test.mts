import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { melbourneCreatedDay, ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { neonOwnsJob, chooseDeskJobs, applyCutoffDeskDocs, applyCutoffDocList, keepNeonOwnedDeskDocs, keepNeonOwnedDocList, mergeTodayRowsByCutoff, neonDocList, loadNeonDeskDocs, loadJobCreatedAtMap, fillMissingJobCreatedAt, dueOnFromOwnDatabase } from "@/lib/platform/cutover/source";
import { quoteValidUntil } from "@/lib/jobs-app/quote-doc";
import { invoiceRecordDueDate } from "@/lib/platform/billing/invoice-copy";
import { mergeDocListRows, docRowsNewestFirst, type BillingDocListRow } from "@/lib/jobs-app/doc-list";
import { deskRowsSorted } from "@/lib/jobs-app/desk-list";
import { backupSkipReason } from "@/lib/platform/cutover/skip";
import { enqueueNotionBackup, listPendingBackups } from "@/lib/platform/cutover/outbox";
import { runNotionBackup } from "@/lib/platform/cutover/backup";
import { neonPrimaryOn, notionBackupOn } from "@/lib/platform/cutover/flags";
import { runCopySync, type SyncSource } from "@/lib/platform/sync/copy";
import { attachQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { testBranchId } from "@/lib/platform/automations/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { DeskDoc } from "@/lib/jobs-app/desk-list";
import type { DocListRow } from "@/lib/jobs-app/doc-list";
import { loadJob } from "@/lib/jobs-app/job-record";
import { upsertJob } from "@/lib/platform/store";
import { keepJobCreatedAtSql, ownPlatformCreatedAt } from "@/lib/platform/jobs/created-at";
import type { MappedJob } from "@/lib/platform/map";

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
    key_pickup_on text,
    keys_returned boolean,
    keys_returned_at text,
    key_email_status text,
    neighbour_contacted text,
    contact_party text,
    intro_email_status text,
    email_msg_id text,
    customer_id text,
    property_id text,
    scheduled_email_send boolean,
    email_thread_id text,
    schedule_contact_name text,
    schedule_contact_phone text,
    schedule_recipient text,
    neighbour_contacted_at text,
    rework boolean,
    address_url text,
    total_cost_inc_gst text,
    emergency boolean,
    notion_created_at timestamptz,
    inactive boolean DEFAULT false,
    edited_at timestamptz,
    native_source text,
    google_calendar_event_id text,
    priority text,
    contact_state text,
    copied_at timestamptz
  )`);
  db.public.registerFunction({
    name: "nullif",
    args: ["text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, blank: string) => (value === blank ? null : value),
  });
  db.public.none(`CREATE TABLE platform.job_tenants (
    id text PRIMARY KEY,
    job_id text,
    name text,
    phone text,
    email text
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
  assert.equal(kept[0]?.amountInc, "480.00");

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

test("a missing own-database job creation time uses the Notion job time for quote and invoice lists", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, notion_created_at)
     VALUES ('job-new', 'emoro', 'Calvin', 'Unit 2/17 Calvin Cr', NULL)`,
  );
  const createdByJob = await loadJobCreatedAtMap(query);
  assert.equal(createdByJob.get("jobnew"), undefined);

  fillMissingJobCreatedAt(createdByJob, [{ jobId: "job-new", createdAt: after }]);
  assert.equal(createdByJob.get("jobnew"), after);

  const notionQuote: DeskDoc = { pageId: "q-new", jobId: "job-new", number: "EMB_Q_0090", docId: "", pdfUrl: "", amountInc: "330.00" };
  const neonQuote: DeskDoc = { pageId: "q-neon", jobId: "job-new", number: "EMB_Q_0090", docId: "", pdfUrl: "", amountInc: "480.00" };
  assert.deepEqual(applyCutoffDeskDocs([notionQuote], [neonQuote], createdByJob, flagsOff), [notionQuote]);
  assert.deepEqual(applyCutoffDeskDocs([notionQuote], [neonQuote], createdByJob, flagsOn), [neonQuote]);
  assert.deepEqual(keepNeonOwnedDeskDocs([{ ...neonQuote, amountInc: "999.00" }], [neonQuote], createdByJob, flagsOn), [neonQuote]);

  const notionList: DocListRow = {
    id: "q-new",
    kind: "quote",
    business: "emoro",
    jobId: "job-new",
    number: "EMB_Q_0090",
    address: "",
    title: "EMB_Q_0090",
    status: "Sent",
    chip: "Sent",
    amountInc: "330.00",
    dueOn: "2026-12-31",
    createdAt: after,
    docId: "",
    pdfUrl: "",
    notionUrl: "",
    invoiceType: "",
    sent: true,
    paidAt: "",
  };
  const neonList: DocListRow = { ...notionList, id: "q-neon", amountInc: "480.00", dueOn: "" };
  assert.deepEqual(applyCutoffDocList([notionList], [neonList], createdByJob, flagsOn), [neonList]);
  assert.equal(keepNeonOwnedDocList([{ ...neonList, amountInc: "999.00", dueOn: "2026-12-01" }], [neonList], createdByJob, flagsOn)[0]?.dueOn, "");
  assert.equal(keepNeonOwnedDocList([{ ...neonList, amountInc: "999.00", dueOn: "2026-12-01" }], [neonList], createdByJob, flagsOn)[0]?.amountInc, "999.00");

  const stillMissing = await loadJobCreatedAtMap(query);
  fillMissingJobCreatedAt(stillMissing, [{ jobId: "job-new", createdAt: "" }]);
  assert.equal(applyCutoffDocList([notionList], [neonList], stillMissing, flagsOn)[0]?.amountInc, "330.00");
});

test("missing billing due dates are calculated from the own-database issue date", async () => {
  assert.equal(quoteValidUntil("2026-12-10"), "2026-12-24");
  assert.equal(quoteValidUntil("2026-12-17"), "2026-12-31");
  assert.equal(invoiceRecordDueDate("stage1", "2026-12-12"), "2026-12-19");
  assert.equal(invoiceRecordDueDate("deposit", "2026-12-12"), "2027-01-11");
  assert.equal(invoiceRecordDueDate("final", "2026-12-14"), "2027-01-13");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "2026-12-31", kind: "quote", issueDate: "2026-12-10" }), "2026-12-31");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "", kind: "quote", issueDate: "2026-12-10" }), "2026-12-24");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "", kind: "quote", issueDate: "" }), "");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "", kind: "invoice", issueDate: "2026-12-12", invoiceType: "Stage 1" }), "2026-12-19");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "", kind: "invoice", issueDate: "2026-12-12", invoiceType: "Deposit" }), "2027-01-11");
  assert.equal(dueOnFromOwnDatabase({ storedDueOn: "", kind: "invoice", issueDate: "", invoiceType: "Final" }), "");

  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, notion_created_at)
     VALUES ('job-new', 'emoro', 'Calvin', 'Unit 2/17 Calvin Cr', $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.quotes (notion_id, business, quote_number, job_id, status, issue_date, quoted_amount_ex_gst, notion_created_at)
     VALUES
       ('quote-66', 'emoro', 'EMB_Q_0066', 'job-new', 'Quote Pending Approve', '2026-12-10', NULL, $1),
       ('quote-90', 'emoro', 'EMB_Q_0090', 'job-new', 'Quote Pending Approve', '2026-12-17', NULL, $1),
       ('quote-blank', 'emoro', 'EMB_Q_0099', 'job-new', 'Draft', NULL, NULL, $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date, amount_ex_gst, notion_created_at)
     VALUES
       ('inv-177', 'emoro', 'EMB_INV_0177', 'job-new', 'Draft', 'Stage 1', '2027-01-02', NULL, $1),
       ('inv-200', 'emoro', 'EMB_INV_0200', 'job-new', 'Draft', 'Final', '2026-12-14', NULL, $1),
       ('inv-blank', 'emoro', 'EMB_INV_0299', 'job-new', 'Draft', 'Final', NULL, NULL, $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.billing_docs (id, kind, business, job_id, number, sections, due_date, valid_until, created_at)
     VALUES
       ('bill-quote', 'quote', 'emoro', 'job-new', 'EMB_Q_0090', '{}'::jsonb, NULL, NULL, $1),
       ('bill-kept', 'invoice', 'emoro', 'job-new', 'EMB_INV_0200', '{"dueDate":"2027-01-13"}'::jsonb, NULL, NULL, $1)`,
    [after],
  );

  const quotes = await neonDocList("quote", "emoro", query);
  const invoices = await neonDocList("invoice", "emoro", query);
  assert.equal(quotes.find((row) => row.number === "EMB_Q_0066")?.dueOn, "2026-12-24");
  assert.equal(quotes.find((row) => row.number === "EMB_Q_0090")?.dueOn, "2026-12-31");
  assert.equal(quotes.find((row) => row.number === "EMB_Q_0099")?.dueOn, "");
  assert.equal(invoices.find((row) => row.number === "EMB_INV_0177")?.dueOn, "2027-01-09");
  assert.equal(invoices.find((row) => row.number === "EMB_INV_0200")?.dueOn, "2027-01-13");
  assert.equal(invoices.find((row) => row.number === "EMB_INV_0299")?.dueOn, "");

  const deskQuotes = await loadNeonDeskDocs("emoro", "quote", query);
  const deskInvoices = await loadNeonDeskDocs("emoro", "invoice", query);
  assert.equal(deskQuotes.find((row) => row.number === "EMB_Q_0066")?.dueOn, "2026-12-24");
  assert.equal(deskInvoices.find((row) => row.number === "EMB_INV_0177")?.dueOn, "2027-01-09");

  const createdByJob = new Map([["jobnew", after]]);
  const notionQuote: DocListRow = { ...(quotes.find((row) => row.number === "EMB_Q_0066") as DocListRow), dueOn: "2026-12-01" };
  const listed = applyCutoffDocList([notionQuote], quotes.filter((row) => row.number === "EMB_Q_0066"), createdByJob, flagsOn);
  const kept = keepNeonOwnedDocList(
    listed.map((row) => ({ ...row, dueOn: row.dueOn || "2026-12-15" })),
    quotes.filter((row) => row.number === "EMB_Q_0066"),
    createdByJob,
    flagsOn,
  );
  assert.equal(kept[0]?.dueOn, "2026-12-24");
});

test("own-database jobs keep edited_at so latest-update sort can put a just-invoiced job first", async () => {
  const loader = readFileSync(new URL("../src/lib/platform/cutover/neon-jobs.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  assert.match(loader, /j\.edited_at/);
  assert.match(loader, /editedAt: stamp\(row\.edited_at\)/);
  assert.match(desk, /editedAt: job\.editedAt \?\? ""/);

  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, notion_created_at, edited_at)
     VALUES
       ('job-old', 'emoro', 'Older job', '1 Test St', 'New Work Order', $1, NULL),
       ('job-rocklea', 'emoro', 'Naomi_ 63 Rocklea Rd, Bulleen', '63 Rocklea Rd, Bulleen', 'Invoicing (final)', $1, $2)`,
    [after, "2026-12-20T14:13:31.000Z"],
  );
  const jobs = await query<{ notion_id: string; status: string | null; edited_at: string | Date | null }>(
    `SELECT notion_id, status, edited_at FROM platform.jobs WHERE business = 'emoro'`,
  );
  const stamp = (value: string | Date | null) => (value instanceof Date ? value.toISOString() : (value ?? ""));
  const rocklea = jobs.find((job) => job.notion_id === "job-rocklea");
  assert.equal(stamp(rocklea?.edited_at ?? null), "2026-12-20T14:13:31.000Z");
  const sorted = deskRowsSorted(
    jobs.map((job) => ({
      id: job.notion_id,
      main: (job.status ?? "").startsWith("Invoicing") ? "invoicing" : "new",
      editedAt: stamp(job.edited_at),
    })),
    "edited",
    "2026-12-21",
  );
  assert.equal(sorted[0]?.id, "job-rocklea");
});

test("quotes and invoices with no Notion creation time sort by billing or copy time", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, notion_created_at)
     VALUES ('job-rocklea', 'emoro', 'Rocklea', '63 Rocklea Rd, Bulleen', $1)`,
    [after],
  );
  await query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, notion_created_at, copied_at)
     VALUES
       ('inv-old', 'emoro', 'EMB_INV_0200', 'job-rocklea', 'Draft', 'Final', '2026-12-18T01:00:00.000Z', '2026-12-18T01:00:00.000Z'),
       ('inv-205', 'emoro', 'EMB_INV_0205', 'job-rocklea', 'Draft', 'general', NULL, '2026-12-20T14:13:00.000Z')`,
  );
  await query(
    `INSERT INTO platform.quotes (notion_id, business, quote_number, job_id, status, notion_created_at, copied_at)
     VALUES
       ('quote-old', 'emoro', 'EMB_Q_0090', 'job-rocklea', 'Draft', '2026-12-18T01:00:00.000Z', '2026-12-18T01:00:00.000Z'),
       ('quote-new', 'emoro', 'EMB_Q_0091', 'job-rocklea', 'Draft', NULL, '2026-12-20T14:00:00.000Z')`,
  );
  await query(
    `INSERT INTO platform.billing_docs (id, kind, business, job_id, number, sections, created_at)
     VALUES ('bill-205', 'invoice', 'emoro', 'job-rocklea', 'EMB_INV_0205', '{}'::jsonb, '2026-12-20T14:13:31.000Z')`,
  );

  const invoices = docRowsNewestFirst(await neonDocList("invoice", "emoro", query));
  const quotes = docRowsNewestFirst(await neonDocList("quote", "emoro", query));
  assert.equal(invoices[0]?.number, "EMB_INV_0205");
  assert.equal(invoices[0]?.createdAt, "2026-12-20T14:13:31.000Z");
  assert.equal(invoices[0]?.address, "63 Rocklea Rd, Bulleen");
  assert.equal(quotes[0]?.number, "EMB_Q_0091");
  assert.equal(quotes[0]?.createdAt, "2026-12-20T14:00:00.000Z");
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

test("a single job read uses the Notion creation time when the own database time is empty", async () => {
  const query = memoryQuery();
  const jobId = "bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, notion_created_at)
     VALUES ($1, 'emoro', 'Neon Calvin', 'Unit 2/17 Calvin Cr', 'Quoting', 'Quoting', NULL)`,
    [jobId],
  );
  const previousFlag = process.env.PLATFORM_NEON_PRIMARY;
  const previousToken = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "test-token";
  const notionPage = (createdTime: string) => new Response(JSON.stringify({
    id: jobId,
    created_time: createdTime,
    properties: {
      Job: { title: [{ plain_text: "Notion Calvin" }] },
      Status: { select: { name: "New Work Order" } },
      Contacts: { relation: [], has_more: false },
    },
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    process.env.PLATFORM_NEON_PRIMARY = "1";
    const afterLoad = await loadJob("emoro", jobId, async (url) => {
      if (String(url).includes(`/pages/${jobId}`)) return notionPage(after);
      if (String(url).includes("/query")) return new Response(JSON.stringify({ results: [] }), { status: 200 });
      return new Response("missing", { status: 404 });
    }, query);
    assert.equal(afterLoad.ok, true);
    if (afterLoad.ok) {
      assert.equal(afterLoad.job.title, "Neon Calvin");
      assert.equal(afterLoad.job.createdAt, "");
    }

    const sameDayLoad = await loadJob("emoro", jobId, async (url) => {
      if (String(url).includes(`/pages/${jobId}`)) return notionPage(onDay);
      if (String(url).includes("/query")) return new Response(JSON.stringify({ results: [] }), { status: 200 });
      return new Response("missing", { status: 404 });
    }, query);
    assert.equal(sameDayLoad.ok, true);
    if (sameDayLoad.ok) assert.equal(sameDayLoad.job.title, "Notion Calvin");

    delete process.env.PLATFORM_NEON_PRIMARY;
    const flagsOffLoad = await loadJob("emoro", jobId, async (url) => {
      if (String(url).includes(`/pages/${jobId}`)) return notionPage(after);
      if (String(url).includes("/query")) return new Response(JSON.stringify({ results: [] }), { status: 200 });
      return new Response("missing", { status: 404 });
    }, query);
    assert.equal(flagsOffLoad.ok, true);
    if (flagsOffLoad.ok) assert.equal(flagsOffLoad.job.title, "Notion Calvin");
  } finally {
    if (previousFlag === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previousFlag;
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
  }
});

test("Notion copy does not overwrite existing post-cutoff quotes, invoices, or visits when the own-database job time is empty", async () => {
  const jobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const quoteId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const invoiceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const visitId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const quotePage = {
    id: quoteId,
    created_time: after,
    properties: {
      "Quote ID": { title: [{ plain_text: "EMB_Q_0090" }] },
      Status: { select: { name: "Quote Sent_Webhook" } },
      Job: { relation: [{ id: jobId }] },
    },
  };
  const invoicePage = {
    id: invoiceId,
    created_time: after,
    properties: {
      "Invoice ID": { title: [{ plain_text: "EMB_INV_0201" }] },
      Status: { select: { name: "Draft" } },
      "Invoice Type": { select: { name: "Final" } },
      Job: { relation: [{ id: jobId }] },
    },
  };
  const visitPage = {
    id: visitId,
    created_time: after,
    properties: {
      Job: { relation: [{ id: jobId }] },
      "Visit #": { number: 1 },
      "Visit Date": { date: { start: "2026-12-12" } },
    },
  };
  const previous = process.env.PLATFORM_NEON_PRIMARY;
  const fetchFor = (page: unknown, jobCreated: string) => (async (url: string | URL) => {
    const href = String(url);
    if (href.includes("/pages/")) return Response.json({ id: jobId, created_time: jobCreated });
    return Response.json({ results: [page], has_more: false, next_cursor: "" });
  }) as typeof fetch;
  try {
    process.env.PLATFORM_NEON_PRIMARY = "1";
    for (const [kind, page, table] of [
      ["quote", quotePage, "platform.quotes"],
      ["invoice", invoicePage, "platform.invoices"],
      ["visit", visitPage, "platform.job_visits"],
    ] as const) {
      const heldSql: string[] = [];
      const heldQuery: Query = async (text) => {
        heldSql.push(text);
        if (text.includes("FROM platform.jobs") && text.includes("notion_created_at")) return [{ notion_created_at: null }] as never[];
        if (text.startsWith("SELECT")) return [{ notion_id: "existing" }] as never[];
        return [];
      };
      const held = await runCopySync({
        dryRun: false,
        branch: testBranchId,
        query: heldQuery,
        token: "token",
        hour: 10,
        fetchImpl: fetchFor(page, after),
        sources: [{ kind, business: "emoro", id: `${kind}-source` }],
      });
      assert.equal(held.body.ok, true);
      assert.equal(heldSql.some((text) => text.startsWith(`INSERT INTO ${table}`)), false);

      const olderSql: string[] = [];
      const olderQuery: Query = attachQueryTransaction(async (text) => {
        olderSql.push(text);
        if (text.includes("FROM platform.jobs") && text.includes("notion_created_at")) return [{ notion_created_at: null }] as never[];
        if (text.includes("information_schema") || text.includes("pg_catalog") || text.includes("pg_proc")) return [] as never[];
        if (text.includes("pg_advisory_xact_lock")) return [{ pg_advisory_xact_lock: true }] as never[];
        if (text.includes("WHERE false")) throw Object.assign(new Error("column document_status does not exist"), { code: "42703" });
        if (text.startsWith("SELECT")) return [{ notion_id: "existing", business: "emoro" }] as never[];
        return [];
      }, async (fn) => fn(olderQuery));
      const older = await runCopySync({
        dryRun: false,
        branch: testBranchId,
        query: olderQuery,
        token: "token",
        hour: 10,
        fetchImpl: fetchFor(page, onDay),
        sources: [{ kind, business: "emoro", id: `${kind}-source` }],
      });
      assert.equal(older.body.ok, true);
      assert.equal(olderSql.some((text) => text.startsWith(`INSERT INTO ${table}`)), true);
    }

    delete process.env.PLATFORM_NEON_PRIMARY;
    const openSql: string[] = [];
    const openQuery: Query = async (text) => {
      openSql.push(text);
      if (text.startsWith("SELECT")) return [];
      return [];
    };
    const open = await runCopySync({
      dryRun: false,
      branch: testBranchId,
      query: openQuery,
      token: "token",
      hour: 10,
      fetchImpl: fetchFor(quotePage, after),
      sources: [{ kind: "quote", business: "emoro", id: "quote-source" }],
    });
    assert.equal(open.body.ok, true);
    assert.equal(openSql.some((text) => text.startsWith("INSERT INTO platform.quotes")), true);
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previous;
  }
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

test("copying a Notion job stores created_time, and a skipped post-cutoff job can still fill a missing time", async () => {
  const query = memoryQuery();
  const jobId = "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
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
  const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };
  const copied = await runCopySync({ dryRun: false, branch: testBranchId, query, token: "token", hour: 10, fetchImpl, sources: [source] });
  assert.equal(copied.body.ok, true);
  const stored = await query<{ notion_created_at: string | Date | null; title: string | null }>(
    `SELECT notion_created_at, title FROM platform.jobs WHERE notion_id = $1`,
    [jobId],
  );
  assert.equal(new Date(stored[0]?.notion_created_at ?? "").toISOString(), after);
  assert.equal(stored[0]?.title, "Notion title");

  await query(`UPDATE platform.jobs SET notion_created_at = NULL, title = 'Own title', edited_at = now() WHERE notion_id = $1`, [jobId]);
  const previous = process.env.PLATFORM_NEON_PRIMARY;
  process.env.PLATFORM_NEON_PRIMARY = "1";
  try {
    const skipped = await runCopySync({ dryRun: false, branch: testBranchId, query, token: "token", hour: 10, fetchImpl, sources: [source] });
    assert.equal(skipped.body.ok, true);
    const filled = await query<{ notion_created_at: string | Date | null; title: string | null }>(
      `SELECT notion_created_at, title FROM platform.jobs WHERE notion_id = $1`,
      [jobId],
    );
    assert.equal(new Date(filled[0]?.notion_created_at ?? "").toISOString(), after);
    assert.equal(filled[0]?.title, "Own title");
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previous;
  }
});

test("a later job write keeps an existing creation time and fills one only when it is missing", async () => {
  assert.equal(ownPlatformCreatedAt("2026-12-10T01:11:09.704Z"), "2026-12-10T01:11:09.704Z");
  assert.match(ownPlatformCreatedAt(""), /^\d{4}-\d{2}-\d{2}T/);
  const query = memoryQuery();
  const row = {
    notionId: "job-keep",
    business: "emoro",
    title: "First",
    description: "",
    status: "Quoting",
    priority: "",
    contactState: "has_contact",
    propertyId: "",
    customerId: "",
    scheduledAt: "",
    scheduledEnd: "",
    googleCalendarEventId: "",
    scheduledEmailSent: false,
    emailThreadId: "",
    scheduleContactName: "",
    scheduleContactPhone: "",
    scheduleRecipient: "",
    completedAt: "",
    departedAt: "",
    keyPickupOn: "",
    keysReturned: false,
    keysReturnedAt: "",
    keyEmailStatus: "",
    neighbourContacted: "",
    neighbourContactedAt: "",
    rework: false,
    introEmailStatus: "",
    addressUrl: "",
    totalCostIncGst: "",
    createdAt: "2026-12-10T01:11:09.704Z",
    contactIds: [],
    address: "1 Test St",
    contactParty: "tenant",
    emergency: false,
  } as MappedJob;
  await upsertJob(query, row);
  await upsertJob(query, { ...row, title: "Second", createdAt: "2026-12-18T00:00:00.000Z" });
  const kept = await query<{ notion_created_at: string | Date | null; title: string | null }>(
    `SELECT notion_created_at, title FROM platform.jobs WHERE notion_id = 'job-keep'`,
  );
  assert.equal(new Date(kept[0]?.notion_created_at ?? "").toISOString(), "2026-12-10T01:11:09.704Z");
  assert.equal(kept[0]?.title, "Second");

  await query(`UPDATE platform.jobs SET notion_created_at = NULL WHERE notion_id = 'job-keep'`);
  await upsertJob(query, { ...row, createdAt: "" });
  const stillEmpty = await query<{ notion_created_at: string | Date | null }>(
    `SELECT notion_created_at FROM platform.jobs WHERE notion_id = 'job-keep'`,
  );
  assert.equal(stillEmpty[0]?.notion_created_at, null);

  await upsertJob(query, { ...row, createdAt: "2026-12-11T00:00:00.000Z" });
  const filled = await query<{ notion_created_at: string | Date | null }>(
    `SELECT notion_created_at FROM platform.jobs WHERE notion_id = 'job-keep'`,
  );
  assert.equal(new Date(filled[0]?.notion_created_at ?? "").toISOString(), "2026-12-11T00:00:00.000Z");
});

test("own-database replacement keeps the quote document amount", () => {
  const createdByJob = new Map([["jobnew", after]]);
  const stored: DocListRow = {
    id: "q-neon",
    kind: "quote",
    business: "emoro",
    jobId: "job-new",
    number: "EMB_Q_0090",
    address: "Unit 2/17 Calvin Cr",
    title: "EMB_Q_0090",
    status: "Quote Pending Approve",
    chip: "Sent",
    amountInc: "330.00",
    dueOn: "2026-12-31",
    createdAt: after,
    docId: "1zMshNNl4ExnrDqPR1_qpS63hYXNeUpg0M1-ioObO0XA",
    pdfUrl: "",
    notionUrl: "",
    invoiceType: "",
    sent: true,
    paidAt: "",
  };
  const documented = { ...stored, amountInc: "480.00" };
  const kept = keepNeonOwnedDocList([documented], [stored], createdByJob, flagsOn);
  assert.equal(kept[0]?.amountInc, "480.00");
  assert.equal(kept[0]?.id, "q-neon");
  assert.equal(kept[0]?.dueOn, "2026-12-31");
  const docs = readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8");
  assert.equal(docs.lastIndexOf("applyLatestDocumentAmounts") > docs.lastIndexOf("keepNeonOwnedDocList"), true);
});

test("job reads and writes stay on the flag, and the cutoff helper is what chooses Neon", () => {
  const jobRecord = readFileSync(new URL("../src/lib/jobs-app/job-record.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8");
  const today = readFileSync(new URL("../src/lib/jobs-app/jobs-today.ts", import.meta.url), "utf8");
  const copy = readFileSync(new URL("../src/lib/platform/sync/copy.ts", import.meta.url), "utf8");
  assert.match(jobRecord, /neonOwnsJob/);
  assert.match(jobRecord, /notionCreatedAt/);
  assert.match(copy, /cutoffJobCreatedAt/);
  assert.match(desk, /chooseDeskJobs/);
  assert.match(docs, /applyCutoffDocList/);
  assert.match(docs, /keepNeonOwnedDocList/);
  assert.match(docs, /fillMissingJobCreatedAt/);
  assert.match(desk, /keepNeonOwnedDeskDocs/);
  assert.match(desk, /fillMissingJobCreatedAt/);
  assert.match(today, /mergeTodayRowsByCutoff/);
  assert.match(copy, /skipNeonOwnedCopy/);
  assert.match(copy, /quoteKeepsDocumentAmount/);
  assert.match(copy, /notion_created_at/);
  assert.match(copy, /fillMissingJobCreatedAt/);
  const store = readFileSync(new URL("../src/lib/platform/store.ts", import.meta.url), "utf8");
  const shadow = readFileSync(new URL("../src/lib/platform/jobs/shadow-record.ts", import.meta.url), "utf8");
  const booking = readFileSync(new URL("../src/lib/job-status/booking-apply.ts", import.meta.url), "utf8");
  const feedback = readFileSync(new URL("../src/lib/platform/feedback/job-status.ts", import.meta.url), "utf8");
  const invoiceDoc = readFileSync(new URL("../src/lib/platform/billing/invoice-doc.ts", import.meta.url), "utf8");
  const native = readFileSync(new URL("../src/lib/platform/native-job/create.ts", import.meta.url), "utf8");
  assert.match(store, /keepJobCreatedAtSql/);
  assert.match(shadow, /notion_created_at/);
  assert.match(booking, /notion_created_at/);
  assert.match(feedback, /notion_created_at/);
  assert.match(invoiceDoc, /notion_created_at/);
  assert.match(native, /job\.createdAt/);
  assert.equal(keepJobCreatedAtSql.includes("COALESCE"), true);
  assert.equal(copy.includes("if (neonPrimary) input = { ...input, dryRun: true }"), false);
  const flags = readFileSync(new URL("../src/lib/platform/cutover/flags.ts", import.meta.url), "utf8");
  assert.equal(flags.includes("PLATFORM_AUTOMATION_LIVE"), false);
});
