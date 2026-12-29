import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { deleteDeskJob } from "@/lib/jobs-app/job-delete";
import {
  deskDeleteAfterCancel,
  deskDeleteAfterClick,
  deskDeleteAfterConfirm,
  deskDeleteAsk,
  deskDeleteCancelLabel,
  deskDeleteConfirmLabel,
  deskDeleteDoneLabel,
  deskDeleteLabel,
  deskRowsWithoutJob,
} from "@/lib/jobs-app/desk-list";
import { loadNeonJob } from "@/lib/platform/cutover/neon-jobs";

const preCutoverId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const postCutoverId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const nativeId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const backupPageId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.none(`CREATE TABLE platform.jobs (
    notion_id text PRIMARY KEY,
    business text NOT NULL,
    title text,
    address text,
    status text,
    status_raw text,
    description text,
    scheduled_at text,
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
    notion_created_at timestamptz,
    customer_id text,
    inactive boolean DEFAULT false,
    edited_at timestamptz,
    native_source text
  )`);
  db.public.none(`CREATE TABLE platform.contacts (notion_id text PRIMARY KEY, name text, email text)`);
  db.public.none(`CREATE TABLE platform.job_tenants (id text PRIMARY KEY, job_id text, name text, phone text, email text)`);
  db.public.none(`CREATE TABLE platform.job_contacts (job_id text, contact_id text, role text)`);
  db.public.none(`CREATE TABLE platform.quotes (notion_id text PRIMARY KEY, job_id text REFERENCES platform.jobs (notion_id), quote_number text)`);
  db.public.none(`CREATE TABLE platform.job_edits (
    id text PRIMARY KEY,
    job_id text,
    business text,
    actor text,
    action text,
    reason text,
    before_text text,
    after_text text,
    at timestamptz
  )`);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

async function insertJob(query: Query, input: { id: string; createdAt: string; native?: boolean; title?: string; address?: string }) {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, contact_party, notion_created_at, native_source, inactive)
     VALUES ($1, 'emoro', $2, $3, 'Quoting', 'tenant', $4::timestamptz, $5, false)`,
    [input.id, input.title ?? "TEST Delete Job", input.address ?? "1 Test Street", input.createdAt, input.native ? "native" : ""],
  );
}

function notionFetch(createdAt: string, options?: { patchOk?: boolean }) {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : "" });
    if (method === "PATCH") {
      if (options?.patchOk === false) return new Response(JSON.stringify({ message: "failed" }), { status: 502 });
      return new Response(JSON.stringify({ archived: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ created_time: createdAt, archived: false }), { status: 200 });
  };
  return { calls, fetchImpl };
}

test("Delete stays behind a confirm step and never deletes on the first click", () => {
  assert.equal(deskDeleteAfterClick("idle"), "confirm");
  assert.equal(deskDeleteAfterConfirm("idle"), "idle");
  assert.equal(deskDeleteAfterConfirm("confirm"), "deleting");
  assert.equal(deskDeleteAfterCancel(), "idle");
  assert.equal(deskDeleteAsk("1 Test Street", "TEST Delete Job"), "Delete 1 Test Street (TEST Delete Job)?");
  assert.equal(deskDeleteLabel, "Delete");
  assert.equal(deskDeleteConfirmLabel, "Confirm Delete");
  assert.equal(deskDeleteCancelLabel, "Cancel");
});

test("a confirmed delete drops the job from the desktop list rows", () => {
  const rows = [{ jobId: preCutoverId }, { jobId: postCutoverId }];
  assert.deepEqual(deskRowsWithoutJob(rows, preCutoverId.replace(/-/g, "")), [{ jobId: postCutoverId }]);
  assert.equal(deskDeleteDoneLabel, "Job deleted.");
});

test("the delete API refuses a missing staff session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/job-delete", { method: "POST" }));
  assert.equal(denied?.status, 401);
  const body = await denied?.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
  const route = readFileSync(new URL("../src/app/jobs/api/job-delete/route.ts", import.meta.url), "utf8");
  assert.match(route, /requireJobsUser/);
  assert.equal(route.indexOf("requireJobsUser") < route.indexOf("deleteDeskJob"), true);
  assert.match(route, /confirm: body\?\.confirm === true/);
});

test("delete refuses to run without confirm and does not touch Neon or Notion", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: preCutoverId, createdAt: "2026-12-01T00:00:00.000Z" });
  const notion = notionFetch("2026-12-01T00:00:00.000Z");
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: preCutoverId,
    confirm: false,
    query,
    fetchImpl: notion.fetchImpl,
    token: "secret",
    env: { PLATFORM_NEON_PRIMARY: "1" },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.message, "Confirm delete first.");
  assert.equal(notion.calls.length, 0);
  const rows = await query<{ inactive: boolean }>(`SELECT inactive FROM platform.jobs WHERE notion_id = $1`, [preCutoverId]);
  assert.equal(rows[0]?.inactive, false);
});

test("a pre-cutover job archives the Notion page and marks the Neon copy inactive", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: preCutoverId, createdAt: "2026-12-01T00:00:00.000Z" });
  await query(`INSERT INTO platform.quotes (notion_id, job_id, quote_number) VALUES ('quote-1', $1, 'EMB_Q_0001')`, [preCutoverId]);
  const notion = notionFetch("2026-12-01T00:00:00.000Z");
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: preCutoverId,
    confirm: true,
    query,
    fetchImpl: notion.fetchImpl,
    token: "secret",
    env: { PLATFORM_NEON_PRIMARY: "1" },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.neon, true);
    assert.equal(result.notion, true);
    assert.equal(result.message, "Job deleted.");
  }
  const patch = notion.calls.find((call) => call.method === "PATCH");
  assert.equal(patch?.url, `https://api.notion.com/v1/pages/${preCutoverId}`);
  assert.equal(patch?.body, JSON.stringify({ archived: true }));
  const job = await query<{ inactive: boolean }>(`SELECT inactive FROM platform.jobs WHERE notion_id = $1`, [preCutoverId]);
  assert.equal(job[0]?.inactive, true);
  const quotes = await query<{ job_id: string }>(`SELECT job_id FROM platform.quotes WHERE notion_id = 'quote-1'`);
  assert.equal(quotes[0]?.job_id, preCutoverId);
  assert.equal(await loadNeonJob("emoro", preCutoverId, query), null);
});

test("a post-cutover job soft-deletes Neon and archives the Notion backup page", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: postCutoverId, createdAt: "2026-12-08T00:00:00.000Z" });
  const notion = notionFetch("2026-12-08T00:00:00.000Z");
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: postCutoverId,
    confirm: true,
    query,
    fetchImpl: notion.fetchImpl,
    token: "secret",
    env: { PLATFORM_NEON_PRIMARY: "1", PLATFORM_NOTION_BACKUP: "1" },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.neon, true);
    assert.equal(result.notion, true);
  }
  const patch = notion.calls.find((call) => call.method === "PATCH");
  assert.equal(patch?.url, `https://api.notion.com/v1/pages/${postCutoverId}`);
  const job = await query<{ inactive: boolean }>(`SELECT inactive FROM platform.jobs WHERE notion_id = $1`, [postCutoverId]);
  assert.equal(job[0]?.inactive, true);
});

test("a native own-database job archives the mapped Notion backup page", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: nativeId, createdAt: "2026-12-10T00:00:00.000Z", native: true });
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, 'emoro', 'platform', 'notion-page-id', '', $3, $3)`,
    [`notion-page-id:${nativeId}`, nativeId, backupPageId],
  );
  const notion = notionFetch("2026-12-10T00:00:00.000Z");
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: nativeId,
    confirm: true,
    query,
    fetchImpl: notion.fetchImpl,
    token: "secret",
    env: { PLATFORM_NEON_PRIMARY: "1", PLATFORM_NOTION_BACKUP: "1" },
  });
  assert.equal(result.ok, true);
  const patch = notion.calls.find((call) => call.method === "PATCH");
  assert.equal(patch?.url, `https://api.notion.com/v1/pages/${backupPageId}`);
  const job = await query<{ inactive: boolean }>(`SELECT inactive FROM platform.jobs WHERE notion_id = $1`, [nativeId]);
  assert.equal(job[0]?.inactive, true);
});

test("a failed Notion archive leaves a clear error and does not report success", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: preCutoverId, createdAt: "2026-12-01T00:00:00.000Z" });
  const notion = notionFetch("2026-12-01T00:00:00.000Z", { patchOk: false });
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: preCutoverId,
    confirm: true,
    query,
    fetchImpl: notion.fetchImpl,
    token: "secret",
    env: {},
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.message, "The job could not be deleted.");
});

test("desktop More actions asks before delete, shows progress, then refreshes the list", () => {
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const more = desk.slice(desk.indexOf("More actions"));
  assert.match(more, /deskDeleteLabel/);
  assert.match(more, /deskDeleteAfterClick/);
  assert.match(more, /deskDeleteAsk\(row.address, row.title\)/);
  assert.match(more, /deskDeleteConfirmLabel/);
  assert.match(more, /deskDeleteCancelLabel/);
  assert.match(more, /deskDeleteBusyLabel/);
  assert.match(more, /\/jobs\/api\/job-delete/);
  assert.match(more, /confirm: true/);
  assert.match(desk, /border-red-200/);
  assert.match(more, /deleteAction/);
  assert.match(desk, /deskRowsWithoutJob/);
  assert.match(desk, /setOpenId\(""\)/);
  assert.match(desk, /deskDeleteDoneLabel/);
  assert.match(desk, /The job could not be deleted/);
  const phone = desk.slice(desk.indexOf("min-[1100px]:hidden"), desk.indexOf("hidden min-h-dvh min-[1100px]:flex"));
  assert.equal(phone.includes("deskDeleteLabel"), false);
});
