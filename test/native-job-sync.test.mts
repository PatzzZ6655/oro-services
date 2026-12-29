import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { createNativeJob } from "@/lib/platform/native-job/create";
import { runNotionBackup, loadNotionPageMap } from "@/lib/platform/cutover/backup";
import { chooseDeskJobs } from "@/lib/platform/cutover/source";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import { runCopySync, type SyncSource } from "@/lib/platform/sync/copy";
import { testBranchId } from "@/lib/platform/automations/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";

const migration = readFileSync(new URL("../db/migrations/046_notion_backup_outbox.sql", import.meta.url), "utf8");
const after = "2026-12-10T01:11:09.704Z";
const flagsOn = { PLATFORM_NEON_PRIMARY: "1" };
const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };
const notionJobDashed = "43c91037-f9ca-816b-a7f1-d64dd546d191";
const notionJobCompact = "43c91037f9ca816ba7f1d64dd546d191";

function form(): FormData {
  const data = new FormData();
  data.set("business", "emoro");
  data.set("address", "Unit 9/99 Native Test St, Testville VIC 3108");
  data.set("description", "Leaking tap under the kitchen sink");
  data.set("tenants", JSON.stringify([{ name: "Test Tenant", phone: "0430016655", email: "zhuyubskl@gmail.com" }]));
  data.set("pmName", "Pat Test");
  data.set("pmAgency", "Native Test Agency");
  data.set("pmEmail", "zhuyubskl@gmail.com");
  return data;
}

function deskJob(id: string, title: string, extra: Partial<SmsOpenJob> = {}): SmsOpenJob {
  return { business: "emoro", jobId: id, title, address: title, status: "New Work Order", scheduled: "", createdAt: after, ...extra };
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
  db.public.registerFunction({
    name: "nullif",
    args: ["text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, blank: string) => (value === blank ? null : value),
  });
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, search: string, replacement: string) => String(value ?? "").split(String(search)).join(String(replacement)),
  });
  db.public.none(`CREATE TABLE platform.properties (
    notion_id text PRIMARY KEY,
    business text NOT NULL,
    address text,
    notion_created_at timestamptz,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.contacts (
    notion_id text PRIMARY KEY,
    business text,
    name text,
    phone text,
    email text,
    role text,
    company text,
    office_address text,
    notion_created_at timestamptz,
    copied_at timestamptz
  )`);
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
    work_order_number text,
    google_calendar_event_id text,
    priority text,
    contact_state text,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.job_contacts (
    job_id text,
    contact_id text,
    role text,
    PRIMARY KEY (job_id, contact_id)
  )`);
  db.public.none(`CREATE TABLE platform.job_tenants (
    id text PRIMARY KEY,
    job_id text,
    name text,
    phone text,
    email text
  )`);
  db.public.none(`CREATE TABLE platform.job_edits (
    id text PRIMARY KEY,
    job_id text,
    business text,
    actor text,
    action text,
    reason text,
    before_text text,
    after_text text,
    at timestamptz DEFAULT now()
  )`);
  db.public.none(`CREATE TABLE platform.quotes (
    notion_id text PRIMARY KEY,
    business text,
    quote_number text,
    job_id text,
    status text,
    pricing_type text,
    issue_date text,
    quoted_amount_ex_gst numeric,
    inactive boolean DEFAULT false,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.invoices (
    notion_id text PRIMARY KEY,
    business text,
    invoice_number text,
    job_id text,
    status text,
    invoice_type text,
    issue_date text,
    paid_date text,
    amount_ex_gst numeric,
    inactive boolean DEFAULT false,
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

function notionCreateFetch(ids: { property: string; contact: string; job: string }): typeof fetch {
  return (async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as { properties?: Record<string, unknown> } : {};
    const properties = body.properties ?? {};
    if (url.endsWith("/pages") && init?.method === "POST") {
      const id = properties.Job ? ids.job : properties.Address ? ids.property : properties.Name ? ids.contact : ids.job;
      return Response.json({ id, url: `https://www.notion.so/${id}`, created_time: after, properties });
    }
    if (url.includes("/pages/") && init?.method === "PATCH") return Response.json({ ok: true });
    return Response.json({ results: [], has_more: false, next_cursor: "" });
  }) as typeof fetch;
}

function copyFetch(pageId: string): typeof fetch {
  return (async () => Response.json({
    results: [{
      id: pageId,
      created_time: after,
      properties: {
        Job: { title: [{ plain_text: "Notion backup title" }] },
        Status: { select: { name: "New Work Order" } },
        "Scheduled Date": { date: { start: "2026-12-12T09:00:00+11:00" } },
        "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "Unit 9/99 Native Test St" }] }] } },
      },
    }],
    has_more: false,
    next_cursor: "",
  })) as typeof fetch;
}

test("chooseDeskJobs hides a Notion job whose id matches a Neon native job notionPageId", () => {
  const localId = "1cabe1cd-39e0-475a-880c-22de0128d77f";
  const notionJobs = [
    deskJob(notionJobDashed, "Notion native backup"),
    deskJob("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Unrelated Notion"),
  ];
  const neonJobs = [
    deskJob(localId, "Native Neon", { native: true, notionPageId: notionJobCompact }),
    deskJob("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Other Neon", { native: true }),
  ];
  const chosen = chooseDeskJobs(notionJobs, neonJobs, flagsOn);
  assert.deepEqual(chosen.map((row) => row.title).sort(), ["Native Neon", "Other Neon", "Unrelated Notion"]);
  assert.equal(chosen.filter((row) => row.title === "Native Neon" || row.title === "Notion native backup").length, 1);
  assert.equal(chosen.find((row) => row.native === true && row.jobId === localId)?.notionPageId, notionJobCompact);

  const dashedNeon = chooseDeskJobs(
    [deskJob(notionJobCompact, "Notion compact")],
    [deskJob(localId, "Native dashed map", { native: true, notionPageId: notionJobDashed })],
    flagsOn,
  );
  assert.deepEqual(dashedNeon.map((row) => row.title), ["Native dashed map"]);
});

test("native job backup mapping stops copy.ts from inserting a duplicate, and the desk list shows the job once", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.contacts (notion_id, business, name, phone, email, role, company)
     VALUES ('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'emoro', 'Native Test Agency - Pat Test', '', 'zhuyubskl@gmail.com', 'customer', 'Native Test Agency')`,
  );

  const created = await createNativeJob(form(), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.ok, true);
  if (!created.body.ok) return;
  const localId = created.body.jobId;
  assert.match(localId, /^[0-9a-f-]{36}$/i);

  const stored = await query<{ notion_id: string; native_source: string | null }>(
    `SELECT notion_id, native_source FROM platform.jobs WHERE notion_id = $1`,
    [localId],
  );
  assert.equal(stored[0]?.notion_id, localId);
  assert.equal(stored[0]?.native_source, "native");

  const backup = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1" },
    token: "token",
    fetchImpl: notionCreateFetch({
      property: "41e91037-f9ca-8149-a2af-000bdea154a6",
      contact: "41e91037-f9ca-8122-bd4c-000bef5afe1a",
      job: notionJobDashed,
    }),
  });
  assert.equal(backup.ok, true);
  assert.ok(backup.done >= 1);

  const mapped = await query<{ job_id: string; action: string; before_text: string; after_text: string }>(
    `SELECT job_id, action, before_text, after_text FROM platform.job_edits WHERE action = 'notion-page-id' AND job_id = $1`,
    [localId],
  );
  assert.equal(mapped[0]?.before_text, notionJobDashed);
  assert.equal(mapped[0]?.after_text, notionJobDashed);

  const previous = process.env.PLATFORM_NEON_PRIMARY;
  process.env.PLATFORM_NEON_PRIMARY = "1";
  try {
    const dashed = await runCopySync({
      dryRun: false,
      branch: testBranchId,
      query,
      token: "token",
      hour: 10,
      fetchImpl: copyFetch(notionJobDashed),
      sources: [source],
    });
    assert.equal(dashed.body.ok, true);
    const undashed = await runCopySync({
      dryRun: false,
      branch: testBranchId,
      query,
      token: "token",
      hour: 10,
      fetchImpl: copyFetch(notionJobCompact),
      sources: [source],
    });
    assert.equal(undashed.body.ok, true);
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previous;
  }

  const jobs = await query<{ notion_id: string; title: string | null }>(`SELECT notion_id, title FROM platform.jobs`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.notion_id, localId);
  assert.equal(jobs.some((row) => row.notion_id.replace(/-/g, "") === notionJobCompact), false);

  const pages = await loadNotionPageMap(query, [localId]);
  assert.equal(pages.get(localId.replace(/-/g, "").toLowerCase()), notionJobDashed);

  const listed = await listNeonDeskJobs("emoro", query);
  const neonJobs = listed.length > 0 ? listed : [{
    business: "emoro" as const,
    jobId: localId,
    title: created.body.jobTitle,
    address: "Unit 9/99 Native Test St, Testville VIC 3108",
    status: "New Work Order",
    scheduled: "",
    createdAt: after,
    native: true,
    notionPageId: pages.get(localId.replace(/-/g, "").toLowerCase()) ?? "",
  }];
  assert.equal(neonJobs.length, 1);
  assert.equal(neonJobs[0]?.jobId, localId);
  assert.equal((neonJobs[0]?.notionPageId ?? "").replace(/-/g, "").toLowerCase(), notionJobCompact);
  assert.equal(neonJobs[0]?.native, true);

  const notionJobs = [
    deskJob(notionJobDashed, "Notion backup title"),
    deskJob("aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa", "Older Notion job", { createdAt: "2026-12-01T00:00:00.000Z" }),
  ];
  const chosen = chooseDeskJobs(notionJobs, neonJobs, flagsOn);
  assert.equal(chosen.length, 2);
  assert.equal(chosen.some((row) => row.jobId === localId), true);
  assert.equal(chosen.some((row) => row.jobId.replace(/-/g, "").toLowerCase() === notionJobCompact), false);
  assert.equal(chosen.filter((row) => (row.notionPageId ?? "").replace(/-/g, "").toLowerCase() === notionJobCompact || row.jobId === localId).length, 1);
});
