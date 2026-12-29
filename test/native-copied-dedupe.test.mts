import assert from "node:assert/strict";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { chooseDeskJobs } from "@/lib/platform/cutover/source";
import { loadOpenClawJobs } from "@/lib/platform/cutover/openclaw-jobs";
import { loadUnscheduled } from "@/lib/jobs-app/calendar-feed";
import { runCopySync, type SyncSource } from "@/lib/platform/sync/copy";
import { importUneditedJobs } from "@/lib/platform/jobs/shadow-record";
import { testBranchId } from "@/lib/platform/automations/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { SampleJob } from "@/lib/platform-jobs/sample";

const localId = "5e532095-1111-4111-8111-111111111111";
const notionDashed = "43c91037-f9ca-816b-a7f1-d64dd546d191";
const notionCompact = "43c91037f9ca816ba7f1d64dd546d191";
const after = "2026-12-10T01:11:09.704Z";
const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };

function deskJob(id: string, title: string, extra: Partial<SmsOpenJob> = {}): SmsOpenJob {
  return { business: "emoro", jobId: id, title, address: title, status: "Contacting Tenant 1", scheduled: "", createdAt: after, ...extra };
}

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, search: string, replacement: string) => String(value ?? "").split(String(search)).join(String(replacement)),
  });
  db.public.registerFunction({
    name: "nullif",
    args: ["text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, blank: string) => (value === blank ? null : value),
  });
  db.public.registerFunction({
    name: "btrim",
    args: ["text"] as never,
    returns: "text" as never,
    implementation: (value: string) => String(value ?? "").trim(),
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
    address_url text,
    google_calendar_event_id text,
    contact_party text,
    contact_state text,
    completed_at text,
    keys_returned boolean,
    intro_email_status text,
    notion_created_at timestamptz,
    customer_id text,
    inactive boolean DEFAULT false,
    native_source text,
    priority text,
    edited_at timestamptz,
    copied_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.contacts (
    notion_id text PRIMARY KEY,
    name text,
    phone text,
    company text,
    email text,
    office_address text
  )`);
  db.public.none(`CREATE TABLE platform.job_tenants (id text PRIMARY KEY, job_id text, name text, phone text, email text)`);
  db.public.none(`CREATE TABLE platform.job_contacts (job_id text, contact_id text, role text)`);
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
  db.public.none(`CREATE TABLE platform.invoices (notion_id text PRIMARY KEY, inactive boolean DEFAULT false)`);
  db.public.none(`CREATE TABLE platform.quotes (notion_id text PRIMARY KEY, inactive boolean DEFAULT false)`);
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
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

async function seedMappedPair(query: Query, mappedPage: string): Promise<void> {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, scheduled_at, intro_email_status, notion_created_at, native_source, inactive)
     VALUES ($1, 'emoro', 'Burke Rd native', 'Burke Rd', 'Contacting Tenant 1', 'Contacting Tenant 1', '', 'sent', $2::timestamptz, 'native', false)`,
    [localId, after],
  );
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, scheduled_at, intro_email_status, notion_created_at, native_source, inactive)
     VALUES ($1, 'emoro', 'Burke Rd copied', 'Burke Rd', 'Contacting Tenant 1', 'Contacting Tenant 1', '', '', $2::timestamptz, '', false)`,
    [notionCompact, after],
  );
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, 'emoro', 'platform', 'notion-page-id', '', $3, $3)`,
    [`notion-page-id:${localId}`, localId, mappedPage],
  );
}

test("chooseDeskJobs keeps the native row over a mapped copied row in either order and when neon-only is on", () => {
  const native = deskJob(localId, "Burke Rd native", { native: true, notionPageId: notionDashed, scheduled: "2026-12-22T09:00", introEmailStatus: "sent" });
  const copied = deskJob(notionCompact, "Burke Rd copied", { native: false, notionPageId: "" });
  const notion = [deskJob(notionDashed, "Burke Rd notion")];
  const primary = { PLATFORM_NEON_PRIMARY: "1" };
  const neonOnly = { PLATFORM_NEON_ONLY: "1" };

  for (const neonJobs of [[native, copied], [copied, native]]) {
    const chosen = chooseDeskJobs(notion, neonJobs, primary);
    assert.deepEqual(chosen.map((row) => row.title), ["Burke Rd native"]);
    assert.equal(chosen[0]?.native, true);
    assert.equal(chosen[0]?.introEmailStatus, "sent");
  }

  for (const neonJobs of [[native, copied], [copied, native]]) {
    const chosen = chooseDeskJobs(notion, neonJobs, neonOnly);
    assert.deepEqual(chosen.map((row) => row.title), ["Burke Rd native"]);
    assert.equal(chosen[0]?.jobId, localId);
  }

  const dashedCopy = chooseDeskJobs(
    [deskJob(notionCompact, "Burke Rd notion")],
    [deskJob(notionDashed, "Burke Rd copied"), deskJob(localId, "Burke Rd native", { native: true, notionPageId: notionCompact })],
    primary,
  );
  assert.deepEqual(dashedCopy.map((row) => row.jobId), [localId]);
});

test("calendar unscheduled tray excludes a mapped copied duplicate", async () => {
  const query = (async (text: string) => {
    if (text.includes("native_source = 'native'")) return [{ notion_id: localId }];
    if (text.includes("notion-page-id")) {
      return [{ id: `notion-page-id:${localId}`, job_id: localId, before_text: notionDashed, after_text: notionDashed }];
    }
    return [
      { id: localId, business: "emoro", address: "Burke Rd", title: "Burke Rd native", status: "Contacting Tenant 1", scheduled: "", phones: "0430016655", visits: "0" },
      { id: notionCompact, business: "emoro", address: "Burke Rd", title: "Burke Rd copied", status: "Contacting Tenant 1", scheduled: "", phones: "", visits: "0" },
      { id: notionDashed, business: "emoro", address: "Burke Rd", title: "Burke Rd copied dashed", status: "Contacting Tenant 1", scheduled: "", phones: "", visits: "0" },
    ];
  }) as Query;
  const tray = await loadUnscheduled(query, false);
  assert.deepEqual(tray.map((row) => row.id), [localId]);
  assert.equal(tray.some((row) => row.title.includes("copied")), false);
});

test("cutoff jobs drop a mapped copied duplicate and keep the native job", async () => {
  const query = memoryQuery();
  await seedMappedPair(query, notionDashed);
  const previousPrimary = process.env.PLATFORM_NEON_PRIMARY;
  const previousOnly = process.env.PLATFORM_NEON_ONLY;
  const previousToken = process.env.NOTION_TOKEN;
  process.env.PLATFORM_NEON_PRIMARY = "1";
  delete process.env.PLATFORM_NEON_ONLY;
  process.env.NOTION_TOKEN = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 })) as typeof fetch;
  try {
    const listed = await loadOpenClawJobs(query);
    assert.equal(listed.ok, true);
    if (!listed.ok) return;
    assert.deepEqual(listed.jobs.map((row) => row.id), [localId]);
    assert.equal(listed.jobs[0]?.native, true);
    assert.equal(listed.jobs.some((row) => row.id.replace(/-/g, "") === notionCompact), false);
  } finally {
    globalThis.fetch = original;
    if (previousPrimary === undefined) delete process.env.PLATFORM_NEON_PRIMARY;
    else process.env.PLATFORM_NEON_PRIMARY = previousPrimary;
    if (previousOnly === undefined) delete process.env.PLATFORM_NEON_ONLY;
    else process.env.PLATFORM_NEON_ONLY = previousOnly;
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
  }
});

function copyFetch(pageId: string): typeof fetch {
  return (async () => Response.json({
    results: [{
      id: pageId,
      created_time: after,
      properties: {
        Job: { title: [{ plain_text: "Burke Rd copied" }] },
        Status: { select: { name: "Contacting Tenant 1" } },
      },
    }],
    has_more: false,
    next_cursor: "",
  })) as typeof fetch;
}

test("platform sync skips a mapped native backup page with dashed and undashed Notion ids", async () => {
  for (const mappedPage of [notionDashed, notionCompact]) {
    const query = memoryQuery();
    await query(
      `INSERT INTO platform.jobs (notion_id, business, title, address, status, notion_created_at, native_source, inactive)
       VALUES ($1, 'emoro', 'Burke Rd native', 'Burke Rd', 'Contacting Tenant 1', $2::timestamptz, 'native', false)`,
      [localId, after],
    );
    await query(
      `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
       VALUES ($1, $2, 'emoro', 'platform', 'notion-page-id', '', $3, $3)`,
      [`notion-page-id:${localId}`, localId, mappedPage],
    );
    for (const pageId of [notionDashed, notionCompact]) {
      const result = await runCopySync({
        dryRun: false,
        branch: testBranchId,
        query,
        token: "token",
        hour: 10,
        fetchImpl: copyFetch(pageId),
        sources: [source],
      });
      assert.equal(result.body.ok, true);
    }
    const jobs = await query<{ notion_id: string }>(`SELECT notion_id FROM platform.jobs`);
    assert.deepEqual(jobs.map((row) => row.notion_id), [localId]);
  }
});

function sampleJob(id: string): SampleJob {
  return {
    id,
    business: "emoro",
    address: "Burke Rd",
    tenantName: "Tenant",
    tenantPhone: "0430016655",
    tenantEmail: "tenant@example.com",
    notionStatus: "Contacting Tenant 1",
    scan: "contacting_tenant",
    scheduledOn: "",
    scheduledStart: "",
    scheduledEnd: "",
    calendarEventId: "",
    emailThreadId: "",
    propertyId: "",
    pmName: "",
    pmEmail: "",
    amountIncGst: null,
    contactState: "has_contact",
    priority: "",
    rework: false,
    title: "Burke Rd copied",
    description: "",
    completedOn: "",
    departedOn: "",
    keyPickupOn: "",
    keysReturned: false,
    keysReturnedOn: "",
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourContactedOn: "",
    quote: null,
    invoice: null,
    warranty: null,
  };
}

test("the daily job import skips a native backup page stored with either Notion id form", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, notion_created_at, native_source, inactive)
     VALUES ($1, 'emoro', 'Burke Rd native', 'Burke Rd', 'Contacting Tenant 1', $2::timestamptz, 'native', false)`,
    [localId, after],
  );
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, 'emoro', 'platform', 'notion-page-id', '', $3, $3)`,
    [`notion-page-id:${localId}`, localId, notionDashed],
  );
  const imported = await importUneditedJobs([sampleJob(notionDashed), sampleJob(notionCompact)], query, testBranchId);
  assert.equal(imported.ok, true);
  const jobs = await query<{ notion_id: string; title: string | null }>(`SELECT notion_id, title FROM platform.jobs`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.notion_id, localId);
  assert.equal(jobs[0]?.title, "Burke Rd native");
});
