import assert from "node:assert/strict";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { neonOwnsJob, chooseDeskJobs } from "@/lib/platform/cutover/source";
import { neonOwnsJobId, cutoffCreatedAtForJob } from "@/lib/platform/cutover/owned-check";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { loadOpenClawJobs } from "@/lib/platform/cutover/openclaw-jobs";
import { deleteDeskJob } from "@/lib/jobs-app/job-delete";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { listNeonDeskJobs, loadNeonJob } from "@/lib/platform/cutover/neon-jobs";
import { reconcileRealCalendars } from "@/lib/platform/calendar/reconcile";
import { writeCalendarNotion } from "@/lib/platform/calendar/notion";
import { loadDeskPayload } from "@/lib/jobs-app/desk-load";
import { testBranchId } from "@/lib/platform/automations/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";

const historicalId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const laterId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const before = "2026-12-01T00:00:00.000Z";
const after = "2026-12-10T00:00:00.000Z";
const flagsOff = {};
const flagsZero = { PLATFORM_NEON_ONLY: "0" };
const neonOnly = { PLATFORM_NEON_ONLY: "1" };
const flagsOn = { PLATFORM_NEON_PRIMARY: "1" };

function job(id: string, createdAt: string, title: string): SmsOpenJob {
  return { business: "emoro", jobId: id, title, address: title, status: "Quoting", scheduled: "", createdAt };
}

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => "11111111-1111-4111-8111-111111111111",
    impure: true,
  });
  db.public.registerFunction({ name: "replace", args: ["text", "text", "text"] as never, returns: "text" as never, implementation: (value: string, search: string, replacement: string) => value.split(search).join(replacement) });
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
    contact_state text,
    intro_email_status text,
    email_msg_id text,
    email_thread_id text,
    google_calendar_event_id text,
    address_url text,
    notion_created_at timestamptz,
    customer_id text,
    inactive boolean DEFAULT false,
    edited_at timestamptz,
    native_source text,
    priority text
  )`);
  db.public.none(`CREATE TABLE platform.contacts (
    notion_id text PRIMARY KEY,
    name text,
    email text,
    phone text,
    company text,
    office_address text,
    role text,
    business text
  )`);
  db.public.none(`CREATE TABLE platform.job_tenants (id text PRIMARY KEY, job_id text, business text DEFAULT 'emoro', name text, phone text, email text)`);
  db.public.none(`CREATE TABLE platform.job_contacts (job_id text, contact_id text, role text, note text)`);
  db.public.none(`CREATE TABLE platform.job_visits (job_id text, event_id text, position integer)`);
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
  db.public.none(`CREATE TABLE platform.notion_backup_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text,
    business text,
    notion_id text,
    idempotency_key text UNIQUE,
    payload jsonb,
    status text,
    attempts integer DEFAULT 0,
    last_error text,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz,
    backed_up_at timestamptz
  )`);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

async function insertJob(query: Query, input: { id: string; createdAt: string; title?: string; status?: string; scheduled?: string }) {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, contact_party, notion_created_at, native_source, inactive, scheduled_at, google_calendar_event_id)
     VALUES ($1, 'emoro', $2, $3, $4, $4, 'tenant', $5::timestamptz, '', false, $6, '')`,
    [input.id, input.title ?? "Historical Job", input.title ?? "1 Test Street", input.status ?? "Quoting", input.createdAt, input.scheduled ?? ""],
  );
}

function notionCalls(fetchImpl: typeof fetch): { calls: string[]; fetchImpl: typeof fetch } {
  const calls: string[] = [];
  const wrapped: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
    return fetchImpl(input, init);
  };
  return { calls, fetchImpl: wrapped };
}

function isNotionCall(call: string): boolean {
  return call.includes("api.notion.com") || call.includes("notion.so");
}

async function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("PLATFORM_NEON_ONLY stays off unless it is exactly 1, and default flags keep the cutoff", () => {
  assert.equal(neonOnlyOn(flagsOff), false);
  assert.equal(neonOnlyOn(flagsZero), false);
  assert.equal(neonOnlyOn({ PLATFORM_NEON_ONLY: "true" }), false);
  assert.equal(neonOnlyOn(neonOnly), true);
  assert.equal(neonPrimaryOn(neonOnly), false);
  assert.equal(neonOwnsJob(before, flagsOff), false);
  assert.equal(neonOwnsJob(before, flagsZero), false);
  assert.equal(neonOwnsJob(after, flagsOn), true);
  assert.equal(neonOwnsJob(before, flagsOn), false);
  assert.equal(neonOwnsJob(before, neonOnly), true);
  assert.equal(neonOwnsJob(after, neonOnly), true);
  assert.equal(neonOwnsJob("", neonOnly), true);
  const notionJobs = [job(historicalId, before, "Old Notion")];
  const neonJobs = [job(historicalId, before, "Old Neon")];
  assert.deepEqual(chooseDeskJobs(notionJobs, neonJobs, flagsOff).map((row) => row.title), ["Old Notion"]);
  assert.deepEqual(chooseDeskJobs(notionJobs, neonJobs, flagsZero).map((row) => row.title), ["Old Notion"]);
  assert.deepEqual(chooseDeskJobs(notionJobs, neonJobs, neonOnly).map((row) => row.title), ["Old Neon"]);
});

test("neon-only owns historical job ids and does not read Notion for the cutoff time", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before });
  await withEnv({ PLATFORM_NEON_ONLY: "1", PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "" }, async () => {
    const original = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input) => {
      seen.push(String(input));
      throw new Error("Notion should not be called");
    }) as typeof fetch;
    try {
      assert.equal(await neonOwnsJobId(historicalId, query), true);
      assert.equal(await cutoffCreatedAtForJob("missing-job", query), "");
      assert.equal(seen.some((url) => url.includes("notion")), false);
    } finally {
      globalThis.fetch = original;
    }
  });
  await withEnv({ PLATFORM_NEON_ONLY: undefined, PLATFORM_NEON_PRIMARY: "1", NOTION_TOKEN: "" }, async () => {
    assert.equal(await neonOwnsJobId(historicalId, query), false);
  });
});

test("enqueueNotionBackup is a no-op when PLATFORM_NEON_ONLY is 1, and still queues when the flag is off", async () => {
  const query = memoryQuery();
  const skipped = await enqueueNotionBackup({
    kind: "job",
    notionId: historicalId,
    payload: { properties: { Status: { select: { name: "Quoting" } } } },
    query,
    env: neonOnly,
  });
  assert.equal(skipped.queued, false);
  assert.equal(skipped.skipped, "neon-only");
  const queued = await enqueueNotionBackup({
    kind: "job",
    notionId: laterId,
    payload: { properties: { Status: { select: { name: "Quoting" } } }, createdAt: after },
    subject: { createdAt: after, title: "TEST later" },
    query,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_NEON_PRIMARY: "1" },
  });
  assert.equal(queued.queued, true);
});

test("cutoff-jobs loads historical Neon jobs and makes zero Notion calls when neon-only is on", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before, title: "Old Neon Job" });
  await insertJob(query, { id: laterId, createdAt: after, title: "New Neon Job" });
  await withEnv({ PLATFORM_NEON_ONLY: "1", PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "" }, async () => {
    const original = globalThis.fetch;
    const tracker = notionCalls(async () => {
      throw new Error("Notion should not be called");
    });
    globalThis.fetch = tracker.fetchImpl;
    try {
      const listed = await loadOpenClawJobs(query);
      assert.equal(listed.ok, true);
      if (!listed.ok) return;
      assert.deepEqual(listed.jobs.map((row) => row.id).sort(), [historicalId, laterId].sort());
      assert.equal(listed.jobs.every((row) => row.source === "own"), true);
      assert.equal(tracker.calls.some(isNotionCall), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("cutoff-jobs still reads Notion when PLATFORM_NEON_ONLY is unset", async () => {
  await withEnv({ PLATFORM_NEON_ONLY: undefined, PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "secret" }, async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
    }) as typeof fetch;
    try {
      const listed = await loadOpenClawJobs();
      assert.equal(listed.ok, true);
      assert.equal(calls.some((url) => url.includes("api.notion.com")), true);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("job delete soft-deletes Neon only and succeeds with an empty Notion token when neon-only is on", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before });
  const tracker = notionCalls(async () => {
    throw new Error("Notion should not be called");
  });
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: historicalId,
    confirm: true,
    query,
    fetchImpl: tracker.fetchImpl,
    token: "",
    env: { PLATFORM_NEON_ONLY: "1", NOTION_TOKEN: "" },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.neon, true);
    assert.equal(result.notion, false);
  }
  assert.equal(tracker.calls.length, 0);
  const rows = await query<{ inactive: boolean }>(`SELECT inactive FROM platform.jobs WHERE notion_id = $1`, [historicalId]);
  assert.equal(rows[0]?.inactive, true);
});

test("job delete still archives Notion for a historical job when neon-only is off", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before });
  const calls: { url: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: (init?.method ?? "GET").toUpperCase() });
    if ((init?.method ?? "GET").toUpperCase() === "PATCH") return new Response(JSON.stringify({ archived: true }), { status: 200 });
    return new Response(JSON.stringify({ created_time: before, archived: false }), { status: 200 });
  };
  const result = await deleteDeskJob({
    business: "emoro",
    jobId: historicalId,
    confirm: true,
    query,
    fetchImpl,
    token: "secret",
    env: { PLATFORM_NEON_PRIMARY: "1" },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.notion, true);
  assert.equal(calls.some((call) => call.method === "PATCH" && call.url.includes(historicalId)), true);
});

test("status change reads and writes Neon for a historical job with zero Notion calls when neon-only is on", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before, status: "Quoting" });
  await withEnv({ PLATFORM_NEON_ONLY: "1", PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "" }, async () => {
    const original = globalThis.fetch;
    const tracker = notionCalls(async () => {
      throw new Error("Notion should not be called");
    });
    globalThis.fetch = tracker.fetchImpl;
    try {
      const loaded = await loadJob("emoro", historicalId, tracker.fetchImpl, query);
      assert.equal(loaded.ok, true);
      if (loaded.ok) assert.equal(loaded.job.status, "Quoting");
      const wrote = await patchJob(historicalId, { Status: { select: { name: "In Progress" } } }, tracker.fetchImpl, query);
      assert.equal(wrote, true);
      const again = await loadJob("emoro", historicalId, tracker.fetchImpl, query);
      assert.equal(again.ok, true);
      if (again.ok) assert.equal(again.job.status, "In Progress");
      assert.equal(tracker.calls.some(isNotionCall), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("status load still reads Notion for a historical job when neon-only is off", async () => {
  await withEnv({ PLATFORM_NEON_ONLY: undefined, PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "secret" }, async () => {
    const calls: string[] = [];
    const loaded = await loadJob("emoro", historicalId, async (url) => {
      calls.push(String(url));
      return new Response(JSON.stringify({
        id: historicalId,
        created_time: before,
        properties: {
          Job: { title: [{ plain_text: "Old Notion Job" }] },
          Status: { select: { name: "Quoting" } },
          "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "1 Test Street" }] }] } },
        },
      }), { status: 200 });
    });
    assert.equal(loaded.ok, true);
    assert.equal(calls.some((url) => url.includes("api.notion.com")), true);
  });
});

test("calendar reconcile stores the event in Neon and skips Notion when neon-only is on", async () => {
  const sql: string[] = [];
  const query = (async (text: string) => {
    if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    sql.push(text);
    if (text.includes("FROM platform.jobs")) {
      return [{
        notion_id: historicalId,
        business: "emoro",
        address: "1 Test Street",
        scheduled_at: "2026-12-22T09:00:00+11:00",
        priority: "High",
        google_calendar_event_id: "evt-old",
        phones: "0411111111",
        names: "Ada",
      }] as never[];
    }
    return [] as never[];
  }) as Query;
  const calls: string[] = [];
  const alerts: string[] = [];
  const fetchImpl = (async (url: RequestInfo | URL) => {
    calls.push(String(url));
    if (String(url).includes("googleapis.com") || String(url).includes("oauth2.googleapis.com")) {
      return Response.json({ id: "evt-old", access_token: "ya29.test" });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  }) as typeof fetch;
  const env = {
    PLATFORM_NEON_ONLY: "1",
    PLATFORM_REAL_CALENDAR: "1",
    CALENDAR_SYNC_ENABLED: "1",
    GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
    GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
    NOTION_TOKEN: "",
  } as unknown as NodeJS.ProcessEnv;
  await withEnv({ PLATFORM_NEON_ONLY: "1", NOTION_TOKEN: "" }, async () => {
    const report = await reconcileRealCalendars({
      dryRun: false,
      branch: testBranchId,
      query,
      env,
      fetchImpl,
      now: new Date("2026-12-21T00:00:00.000Z"),
      alert: async (text) => {
        alerts.push(text);
        return true;
      },
    });
    assert.equal(report.wrote, true);
    assert.equal(report.notionFailures.length, 0);
    assert.equal(alerts.length, 0);
    assert.equal(calls.some((url) => url.includes("api.notion.com")), false);
    assert.equal(sql.some((text) => text.includes("UPDATE platform.jobs SET google_calendar_event_id")), true);
    const wrote = await writeCalendarNotion({
      jobId: historicalId,
      eventId: "evt-old",
      fetchImpl,
      token: "",
    });
    assert.equal(wrote, false);
    assert.equal(calls.some((url) => url.includes("api.notion.com")), false);
  });
});

test("calendar reconcile still writes Notion when neon-only is off", async () => {
  const query = (async (text: string) => {
    if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    if (text.includes("FROM platform.jobs")) {
      return [{
        notion_id: historicalId,
        business: "emoro",
        address: "1 Test Street",
        scheduled_at: "2026-12-22T09:00:00+11:00",
        priority: "High",
        google_calendar_event_id: "evt-old",
        phones: "0411111111",
        names: "Ada",
      }] as never[];
    }
    return [] as never[];
  }) as Query;
  const calls: string[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(url)}`);
    if (String(url).includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if (String(url).includes("googleapis.com")) return Response.json({ id: "evt-old" });
    if (String(url).includes("api.notion.com")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  await withEnv({ PLATFORM_NEON_ONLY: undefined, PLATFORM_NEON_PRIMARY: undefined, NOTION_TOKEN: "notion-test-token" }, async () => {
    const report = await reconcileRealCalendars({
      dryRun: false,
      branch: testBranchId,
      query,
      env: {
        PLATFORM_REAL_CALENDAR: "1",
        CALENDAR_SYNC_ENABLED: "1",
        GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
        GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
        GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
        NOTION_TOKEN: "notion-test-token",
      } as unknown as NodeJS.ProcessEnv,
      fetchImpl,
      now: new Date("2026-12-21T00:00:00.000Z"),
      alert: async () => true,
    });
    assert.equal(report.wrote, true);
    assert.equal(calls.some((call) => call.includes("api.notion.com")), true);
  });
});

test("the desk list loads Neon jobs and makes zero Notion calls when neon-only is on and the token is empty", async () => {
  const query = memoryQuery();
  await insertJob(query, { id: historicalId, createdAt: before, title: "Old Neon Job", status: "Quoting" });
  const loadedJob = await loadNeonJob("emoro", historicalId, query);
  assert.equal(loadedJob?.title, "Old Neon Job");

  const deskQuery = (async (text: string) => {
    if (text.includes("FROM platform.jobs") && text.includes("j.business")) {
      return [{
        notion_id: historicalId,
        business: "emoro",
        title: "Old Neon Job",
        address: "1 Test Street",
        status: "Quoting",
        status_raw: "Quoting",
        description: "",
        scheduled_at: "",
        departed_at: "",
        completed_at: "",
        key_pickup_on: "",
        keys_returned: false,
        key_email_status: "",
        contact_party: "tenant",
        intro_email_status: "",
        notion_created_at: before,
        edited_at: "",
        native_source: "",
        pm_email: "",
        tenant_name: "",
        tenant_phone: "",
        tenant_email: "",
      }] as never[];
    }
    if (text.includes("FROM platform.job_edits")) return [] as never[];
    if (text.includes("FROM platform.jobs")) return [{ notion_id: historicalId, notion_created_at: before }] as never[];
    return [] as never[];
  }) as Query;

  await withEnv({
    PLATFORM_NEON_ONLY: "1",
    PLATFORM_NEON_PRIMARY: undefined,
    NOTION_TOKEN: "",
  }, async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      throw new Error(`unexpected fetch ${String(input)}`);
    }) as typeof fetch;
    try {
      const listed = await listNeonDeskJobs("emoro", deskQuery, "active");
      assert.equal(listed.some((row) => row.jobId === historicalId), true);
      const payload = await loadDeskPayload("emoro", "active", deskQuery);
      assert.equal(payload.ok, true);
      assert.equal(payload.rows.some((row) => row.jobId === historicalId), true);
      assert.equal(calls.some((url) => url.includes("api.notion.com") || url.includes("notion.so")), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("the desk list still reads Notion when PLATFORM_NEON_ONLY is unset", async () => {
  await withEnv({
    PLATFORM_NEON_ONLY: undefined,
    PLATFORM_NEON_PRIMARY: undefined,
    NOTION_TOKEN: "secret",
  }, async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
    }) as typeof fetch;
    try {
      const payload = await loadDeskPayload("emoro", "active");
      assert.equal(payload.ok, true);
      assert.equal(calls.some((url) => url.includes("api.notion.com")), true);
    } finally {
      globalThis.fetch = original;
    }
  });
});
