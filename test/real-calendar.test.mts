import assert from "node:assert/strict";
import test from "node:test";

import { applyBooking } from "@/lib/job-status/booking-apply";
import { shadowVisitPlan } from "@/lib/job-status/keys";
import { googleEventResource } from "@/lib/platform/calendar/write";
import { alertCalendarNotion, calendarNotionProperties, makeCalendarDescription } from "@/lib/platform/calendar/notion";
import { syncAllowed } from "@/lib/platform/parallel/report";
import { reconcileRealCalendars } from "@/lib/platform/calendar/reconcile";
import { melbourneDateTime, melbourneOffset } from "@/lib/platform/calendar/zone";
import { runCopySync, type SyncSource } from "@/lib/platform/sync/copy";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };

test("calendar times use the Melbourne offset for that day", () => {
  assert.equal(melbourneOffset("2026-12-08"), "+11:00");
  assert.equal(melbourneOffset("2026-07-01"), "+10:00");
  const winter = shadowVisitPlan({ id: "job", business: "emoro", address: "1 Test St", date: "2026-07-01", time: "09:00" });
  assert.equal(winter.payload.start, "2026-07-01T09:00:00+10:00");
  assert.equal(winter.payload.end.endsWith("+10:00"), true);
  assert.equal(melbourneDateTime("2026-12-08", "09:00"), "2026-12-08T09:00:00+11:00");
  assert.equal(winter.payload.start.includes("+11:00"), false);
});

test("an update leaves a Make event's description and colour alone", () => {
  const payload = {
    summary: "1 Test St_Schedule Updated",
    location: "1 Test St",
    description: makeCalendarDescription("Ada", "0411111111", "High"),
    start: "2026-12-08T09:00:00+11:00",
    end: "2026-12-08T10:00:00+11:00",
    colorId: "6",
    keepStyle: "1",
  };
  const resource = googleEventResource(payload);
  assert.equal("description" in resource, false);
  assert.equal("colorId" in resource, false);
  assert.equal(resource.summary, "1 Test St_Schedule Updated");
  const created = googleEventResource({ ...payload, keepStyle: "" });
  assert.equal(created.description, "Ada: 0411111111_High");
  assert.equal(created.colorId, "6");
});

test("the Notion event id and checkbox can be written again with the same values", () => {
  const first = calendarNotionProperties({ eventId: "evt-1" });
  const second = calendarNotionProperties({ eventId: "evt-1" });
  assert.deepEqual(first, second);
  assert.deepEqual(first["Scheduled Email Send"], { checkbox: true });
  assert.deepEqual(first["Google Calendar Event ID"], { rich_text: [{ type: "text", text: { content: "evt-1" } }] });
  const cleared = calendarNotionProperties({ clear: true });
  assert.deepEqual(cleared["Scheduled Date"], { date: null });
  assert.deepEqual(cleared["Google Calendar Event ID"], { rich_text: [] });
});

test("a real booking saves the visit and Notion date only when the new flag is on, and cancel clears them", async () => {
  const previous = process.env.PLATFORM_REAL_CALENDAR;
  const sync = process.env.CALENDAR_SYNC_ENABLED;
  const guard = process.env.PLATFORM_TEST_ONLY_JOBS;
  const token = process.env.NOTION_TOKEN;
  const id = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const secret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const refresh = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
  const sql: string[] = [];
  const notion: string[] = [];
  const google: string[] = [];
  const query = (async (text: string) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    sql.push(text);
    if (text.includes("job_tenants")) return [{ phone: "0411111111" }] as never[];
    if (text.includes("tenant_chases")) return [] as never[];
    if (text.includes("FROM platform.jobs")) return [{ google_calendar_event_id: "evt-old", address: "1 Test St", priority: "High" }] as never[];
    if (text.includes("job_visits") && text.includes("SELECT")) return [] as never[];
    return [] as never[];
  }) as Query;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("api.notion.com")) {
      notion.push(typeof init?.body === "string" ? init.body : "");
      return Response.json({ ok: true });
    }
    google.push(init?.method ?? "GET");
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ id: "evt-new" });
  }) as typeof fetch;
  const booking = {
    query,
    jobId: "job-1",
    business: "emoro" as const,
    action: "cancel" as const,
    date: "2026-12-08",
    time: "09:00",
    notify: false,
    phone: "0411111111",
    address: "1 Test St",
    tenantName: "Ada",
    tenantEmail: "ada@example.com",
    pmEmail: "pm@example.com",
    actor: "pat",
  };
  try {
    process.env.CALENDAR_SYNC_ENABLED = "1";
    process.env.PLATFORM_TEST_ONLY_JOBS = "1";
    delete process.env.PLATFORM_REAL_CALENDAR;
    const refused = await applyBooking(booking);
    assert.equal(refused.ok, false);
    assert.equal(google.some((method) => method === "DELETE"), false);
    process.env.PLATFORM_REAL_CALENDAR = "1";
    process.env.NOTION_TOKEN = "notion-test-token";
    process.env.GOOGLE_CALENDAR_CLIENT_ID = "cal-client";
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "cal-secret";
    process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "refresh-token-value";
    const cancelled = await applyBooking(booking);
    assert.equal(cancelled.ok, true);
    assert.equal(google.includes("DELETE"), true);
    assert.match(sql.join("\n"), /google_calendar_event_id = ''/);
    assert.match(sql.join("\n"), /DELETE FROM platform.job_visits/);
    assert.match(notion.join("\n"), /"date":null/);
    sql.length = 0;
    const booked = await applyBooking({ ...booking, action: "book" });
    assert.equal(booked.ok, true);
    assert.match(sql.join("\n"), /INSERT INTO platform.job_visits/);
    assert.match(notion.at(-1) ?? "", /Scheduled Date/);
    assert.match(notion.at(-1) ?? "", /Scheduled Email Send/);
    assert.equal((notion.at(-1) ?? "").includes("time_zone"), false);
    assert.match(notion.at(-1) ?? "", /\+11:00|\+10:00/);
    assert.equal(booked.mailed, false);
  } finally {
    globalThis.fetch = original;
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("PLATFORM_REAL_CALENDAR", previous);
    restore("CALENDAR_SYNC_ENABLED", sync);
    restore("PLATFORM_TEST_ONLY_JOBS", guard);
    restore("NOTION_TOKEN", token);
    restore("GOOGLE_CALENDAR_CLIENT_ID", id);
    restore("GOOGLE_CALENDAR_CLIENT_SECRET", secret);
    restore("GOOGLE_CALENDAR_REFRESH_TOKEN", refresh);
  }
});

test("the scheduled sync reports create, update, and claim, and writes only when the flag is on", async () => {
  const now = new Date("2026-12-08T00:00:00.000Z");
  const rows = [
    { notion_id: "job-update", business: "emoro", address: "1 Test St", scheduled_at: "2026-12-09T09:00:00+11:00", priority: "High", google_calendar_event_id: "evt-kept", phones: "0411111111", names: "Ada" },
    { notion_id: "job-claim", business: "emporo", address: "4 Beach Road", scheduled_at: "2026-12-09T10:00:00+11:00", priority: "", google_calendar_event_id: "", phones: "0422000000", names: "Lee" },
    { notion_id: "job-new", business: "emoro", address: "9 Hill Court", scheduled_at: "2026-12-10T15:00:00+11:00", priority: "", google_calendar_event_id: "", phones: "0433000000", names: "Pat" },
    { notion_id: "job-test", business: "emoro", address: "Test", scheduled_at: "2026-12-10T15:00:00+11:00", priority: "", google_calendar_event_id: "", phones: "0430016655", names: "Test" },
  ];
  const methods: string[] = [];
  const query = (async (text: string) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    if (text.includes("FROM platform.jobs")) return rows as never[];
    return [] as never[];
  }) as Query;
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    const href = String(url);
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ items: [{ id: "evt-beach", status: "confirmed", location: "4 Beach Road", summary: "4 Beach Road_Schedule Created", start: { dateTime: "2026-12-09T10:05:00+11:00" } }] });
    }
    return Response.json({ id: "evt-made" });
  }) as typeof fetch;
  const env = {
    GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
    GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
    CALENDAR_SYNC_ENABLED: "1",
  } as unknown as NodeJS.ProcessEnv;
  const preview = await reconcileRealCalendars({ dryRun: true, branch: testBranchId, query, env, fetchImpl, now });
  assert.equal(preview.wouldUpdate, 1);
  assert.equal(preview.wouldClaim, 1);
  assert.equal(preview.wouldCreate, 1);
  assert.equal(preview.wrote, false);
  assert.equal(preview.items.length, 3);
  assert.equal(preview.testJobs.length, 1);
  assert.equal(preview.testJobs[0]?.test, true);
  assert.equal(preview.testJobs[0]?.address, "Test");
  assert.equal(preview.items.some((item) => item.test), false);
  const claimed = preview.items.find((item) => item.action === "would_claim");
  assert.equal(claimed?.eventId, "evt-beach");
  assert.match(claimed?.title ?? "", /4 Beach Road_Schedule Created/);
  assert.equal(claimed?.company, "Emporo Plumbing");
  assert.match(claimed?.scheduled ?? "", /2026-12-09T10:00/);
  assert.equal(methods.includes("POST") || methods.includes("PATCH"), true);
  const writes = methods.filter((method) => method === "POST" || method === "PATCH");
  assert.equal(writes.every((method) => method === "POST"), true);
  const held = await reconcileRealCalendars({ dryRun: false, branch: testBranchId, query, env, fetchImpl, now });
  assert.equal(held.wrote, false);
  const refused = await reconcileRealCalendars({ dryRun: false, branch: productionBranchId, query, env: { ...env, PLATFORM_REAL_CALENDAR: "1" }, fetchImpl, now });
  assert.equal(refused.wouldCreate, 0);
  methods.length = 0;
  const live = await reconcileRealCalendars({ dryRun: false, branch: testBranchId, query, env: { ...env, PLATFORM_REAL_CALENDAR: "1", NOTION_TOKEN: "notion-test-token" }, fetchImpl, now });
  assert.equal(live.wrote, true);
  assert.equal(methods.includes("PATCH") || methods.includes("POST"), true);
});

test("the copy sync stores the calendar event id on the job and on visit 1", async () => {
  const sql: { text: string; params: unknown[] }[] = [];
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    sql.push({ text, params });
    if (text.includes("sync_state") && text.startsWith("SELECT")) return [] as never[];
    return [] as never[];
  }) as Query;
  const page = {
    id: "42f91037-f9ca-8100-a6aa-d3485b787543",
    properties: {
      Job: { title: [{ plain_text: "1 Test St" }] },
      Status: { select: { name: "Scheduled" } },
      "Scheduled Date": { date: { start: "2026-12-09T09:00:00+11:00" } },
      "Google Calendar Event ID": { rich_text: [{ plain_text: "evt-copied" }] },
    },
  };
  const fetchImpl = (async () => Response.json({ results: [page], has_more: false })) as typeof fetch;
  const result = await runCopySync({ dryRun: false, branch: testBranchId, query, token: "token", hour: 10, fetchImpl, sources: [source] });
  assert.equal(result.status, 200);
  const job = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(job?.params.includes("evt-copied"), true);
  const visit = sql.find((row) => row.text.includes("UPDATE platform.job_visits"));
  assert.equal(visit?.params[1], "evt-copied");
  assert.match(visit?.text ?? "", /position = 1/);
});

test("the date range is applied in SQL and every later page is read", async () => {
  const offsets: number[] = [];
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    assert.match(text, /substring\(COALESCE\(j\.scheduled_at/);
    assert.equal(params[0], "2026-12-08");
    assert.equal(params[1], "2026-12-22");
    offsets.push(Number(params[3]));
    const offset = Number(params[3]);
    const count = offset === 0 ? 20 : 1;
    return Array.from({ length: count }, (_, index) => ({
      notion_id: `job-${offset + index}`,
      business: "emoro",
      address: `${offset + index} Test St`,
      scheduled_at: "2026-12-09T09:00:00+11:00",
      priority: "",
      google_calendar_event_id: "evt-kept",
      phones: "0411111111",
      names: "Ada",
    })) as never[];
  }) as Query;
  const preview = await reconcileRealCalendars({
    dryRun: true,
    branch: testBranchId,
    query,
    now: new Date("2026-12-08T00:00:00.000Z"),
    fetchImpl: (async () => Response.json({})) as typeof fetch,
  });
  assert.deepEqual(offsets, [0, 20]);
  assert.equal(preview.wouldUpdate, 21);
  assert.equal(preview.items.length, 21);
  assert.equal(preview.testJobs.length, 0);
});

test("a failed Notion write is reported, the copy keeps the event id, and the next sync tries Notion again", async () => {
  const alerts: string[] = [];
  const sql: string[] = [];
  let notionFails = true;
  const row = { notion_id: "job-new", business: "emoro", address: "9 Hill Court", scheduled_at: "2026-12-10T15:00:00+11:00", priority: "", google_calendar_event_id: "", phones: "0433000000", names: "Pat" };
  const query = (async (text: string) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    sql.push(text);
    if (text.includes("FROM platform.jobs")) return [row] as never[];
    if (text.includes("google_calendar_event_id = $2")) row.google_calendar_event_id = "evt-made";
    return [] as never[];
  }) as Query;
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("api.notion.com")) return new Response("no", { status: notionFails ? 500 : 200 });
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if ((init?.method ?? "GET") === "GET") return Response.json({ items: [] });
    return Response.json({ id: "evt-made" });
  }) as typeof fetch;
  const env = {
    GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
    GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
    CALENDAR_SYNC_ENABLED: "1",
    PLATFORM_REAL_CALENDAR: "1",
    NOTION_TOKEN: "notion-test-token",
  } as unknown as NodeJS.ProcessEnv;
  const first = await reconcileRealCalendars({
    dryRun: false,
    branch: testBranchId,
    query,
    env,
    fetchImpl,
    now: new Date("2026-12-08T00:00:00.000Z"),
    alert: async (text) => {
      alerts.push(text);
      return true;
    },
  });
  assert.equal(first.created, 1);
  assert.equal(first.notionFailures.length, 1);
  assert.match(sql.join("\n"), /google_calendar_event_id = \$2/);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.includes("notion-test-token"), false);
  notionFails = false;
  const second = await reconcileRealCalendars({
    dryRun: false,
    branch: testBranchId,
    query,
    env,
    fetchImpl,
    now: new Date("2026-12-08T00:00:00.000Z"),
    alert: async () => {
      throw new Error("must not alert");
    },
  });
  assert.equal(second.notionFailures.length, 0);
  assert.equal(second.updated, 1);
});

test("a dry run is allowed outside 07:00-19:00, and a real run is not", async () => {
  assert.equal(syncAllowed(true, 21), true);
  assert.equal(syncAllowed(false, 21), false);
  assert.equal(syncAllowed(false, 10), true);
  const query = (async () => []) as Query;
  const fetchImpl = (async () => Response.json({ results: [], has_more: false })) as typeof fetch;
  const closed = await runCopySync({ dryRun: false, branch: testBranchId, query, token: "token", hour: 21, fetchImpl, sources: [source] });
  assert.equal(closed.body.ok && closed.body.skipped, true);
  const open = await runCopySync({ dryRun: true, branch: testBranchId, query, token: "token", hour: 21, fetchImpl, sources: [source] });
  assert.equal(open.status, 200);
  assert.equal(open.body.ok && open.body.skipped, undefined);
});

test("the Notion failure alert uses the Jobs topic and does not need a real post", async () => {
  const previous = process.env.TELEGRAM_JOBS_THREAD_ID;
  process.env.TELEGRAM_JOBS_THREAD_ID = "42";
  let thread = "";
  try {
    const sent = await alertCalendarNotion("Notion did not store the calendar event.", {
      TELEGRAM_BOT_TOKEN: "bot-token",
      TELEGRAM_ALERT_CHAT_ID: "chat-1",
    }, (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { message_thread_id?: number; text?: string };
      thread = String(body.message_thread_id ?? "");
      assert.equal(body.text?.includes("bot-token"), false);
      return Response.json({ ok: true, result: { message_id: 1 } });
    }) as typeof fetch);
    assert.equal(sent, true);
    assert.equal(thread, "42");
  } finally {
    if (previous === undefined) delete process.env.TELEGRAM_JOBS_THREAD_ID;
    else process.env.TELEGRAM_JOBS_THREAD_ID = previous;
  }
});
