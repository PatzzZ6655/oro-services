import assert from "node:assert/strict";
import test from "node:test";
import { applyBooking } from "@/lib/job-status/booking-apply";
import type { Query } from "@/lib/jobs/queries";
import { addressesMatch, eventMatchesVisit, pickClaim, previewCalendarSync, type ListedEvent } from "@/lib/platform/calendar/claim";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import { calendarSyncRealJobs, skippedNotTest } from "@/lib/platform/test-job";

const calendarId = "c_test@group.calendar.google.com";
const start = "2026-12-08T09:00:00+11:00";
const env = {
  CALENDAR_SYNC_ENABLED: "1",
  CALENDAR_SYNC_REAL_JOBS: "1",
  PLATFORM_TEST_ONLY_JOBS: "1",
  GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
  GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
  GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
};

function payload(extra: Record<string, string> = {}): Record<string, string> {
  return {
    action: "create",
    calendar: calendarId,
    summary: "12 Smith Street_Schedule Created",
    location: "12 Smith Street, Richmond VIC 3121",
    start,
    end: "2026-12-08T10:00:00+11:00",
    description: "visit",
    colorId: "6",
    reminderMethod: "popup",
    reminderMinutes: "60",
    phone: "0412345678",
    ...extra,
  };
}

function event(id: string, at: string, location = "12 Smith St Richmond"): ListedEvent {
  return { id, status: "confirmed", location, summary: `${location}_Schedule Created`, startMs: Date.parse(at), allDay: false, date: at.slice(0, 10) };
}

function calendarFetch(input: {
  listed?: ListedEvent[];
  stored?: { status: string } | "missing";
}) {
  const methods: string[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    methods.push(method);
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if (method === "GET" && href.includes("/events/")) {
      if (input.stored === "missing") return new Response("missing", { status: 404 });
      return Response.json({ id: href.split("/").pop(), status: input.stored?.status ?? "confirmed" });
    }
    if (method === "GET") {
      return Response.json({
        items: (input.listed ?? []).map((item) => ({
          id: item.id,
          status: item.status,
          location: item.location,
          summary: item.summary,
          start: { dateTime: new Date(item.startMs ?? 0).toISOString() },
        })),
      });
    }
    if (method === "POST") return Response.json({ id: "evt-new" });
    if (method === "PATCH") return Response.json({ id: href.split("/").pop() });
    return new Response("no", { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, methods };
}

test("an address matches after normalisation and a start must be within 15 minutes", () => {
  assert.equal(calendarSyncRealJobs({}), false);
  assert.equal(calendarSyncRealJobs({ CALENDAR_SYNC_REAL_JOBS: "0" }), false);
  assert.equal(calendarSyncRealJobs({ CALENDAR_SYNC_REAL_JOBS: "1" }), true);
  assert.equal(addressesMatch("12 Smith Street, Richmond VIC 3121", "12 Smith St Richmond"), true);
  assert.equal(addressesMatch("12 Smith Street", "99 Other Road"), false);
  const visit = event("evt-live", "2026-12-08T09:10:00+11:00");
  assert.equal(eventMatchesVisit(visit, "12 Smith Street, Richmond VIC 3121", start, false), true);
  assert.equal(eventMatchesVisit(event("evt-early", "2026-12-08T08:44:00+11:00"), "12 Smith Street", start, false), false);
  assert.equal(eventMatchesVisit(event("evt-edge", "2026-12-08T08:45:00+11:00"), "12 Smith Street", start, false), true);
  assert.equal(eventMatchesVisit(event("evt-late", "2026-12-08T09:16:00+11:00"), "12 Smith Street", start, false), false);
  const picked = pickClaim([
    event("evt-far", "2026-12-08T09:14:00+11:00"),
    event("evt-near", "2026-12-08T09:02:00+11:00"),
  ], "12 Smith Street", start, false);
  assert.equal(picked?.id, "evt-near");
});

test("the real-job flag stays off unless it is exactly 1, and a real job is then unchanged", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return Response.json({ access_token: "token", id: "evt-new" });
  }) as typeof fetch;
  const skipped = await applyCalendarPlan(payload(), fetchImpl, { ...env, CALENDAR_SYNC_REAL_JOBS: "0" });
  assert.equal(skipped.action, "skipped");
  assert.equal(skipped.reason, skippedNotTest);
  assert.equal(skipped.created, false);
  assert.equal(calls, 0);
});

test("a matching event is claimed and a second event is not created", async () => {
  const seen = calendarFetch({ listed: [event("evt-live", "2026-12-08T09:10:00+11:00")] });
  const written = await applyCalendarPlan(payload(), seen.fetchImpl, env);
  assert.equal(written.action, "patch");
  assert.equal(written.created, false);
  assert.equal(written.eventId, "evt-live");
  assert.equal(written.reason, "claimed");
  assert.equal(seen.methods.includes("POST"), true);
  assert.equal(seen.methods.filter((method) => method === "POST").length, 1);
  assert.equal(seen.methods.includes("PATCH"), true);
  const created = calendarFetch({ listed: [event("evt-other", "2026-12-08T09:00:00+11:00", "99 Other Road")] });
  const inserted = await applyCalendarPlan(payload(), created.fetchImpl, env);
  assert.equal(inserted.action, "insert");
  assert.equal(inserted.eventId, "evt-new");
  assert.equal(created.methods.filter((method) => method === "POST").length, 2);
});

test("a cancelled or missing stored event is not recreated until the calendar has no match", async () => {
  const claimed = calendarFetch({
    stored: { status: "cancelled" },
    listed: [event("evt-live", "2026-12-08T09:00:00+11:00")],
  });
  const rebound = await applyCalendarPlan(payload({ event: "evt-old", action: "update" }), claimed.fetchImpl, env);
  assert.equal(rebound.action, "patch");
  assert.equal(rebound.eventId, "evt-live");
  assert.equal(rebound.created, false);
  assert.equal(claimed.methods.filter((method) => method === "POST").length, 1);
  const missing = calendarFetch({ stored: "missing", listed: [] });
  const inserted = await applyCalendarPlan(payload({ event: "evt-old", action: "update" }), missing.fetchImpl, env);
  assert.equal(inserted.action, "insert");
  assert.equal(inserted.eventId, "evt-new");
  assert.equal(missing.methods.filter((method) => method === "POST").length, 2);
  const kept = calendarFetch({ stored: { status: "confirmed" }, listed: [event("evt-other", start)] });
  const patched = await applyCalendarPlan(payload({ event: "evt-kept", action: "update" }), kept.fetchImpl, env);
  assert.equal(patched.eventId, "evt-kept");
  assert.equal(patched.reason, "patched");
  assert.equal(kept.methods.includes("PATCH"), true);
  assert.equal(kept.methods.filter((method) => method === "GET").length, 1);
});

test("a dry run reports the decision and does not write", async () => {
  const methods: string[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    methods.push(method);
    const href = String(url);
    if (href.includes("/events/evt-kept")) return Response.json({ id: "evt-kept", status: "confirmed" });
    if (href.includes("/events/evt-gone")) return new Response("missing", { status: 404 });
    return Response.json({
      items: [{
        id: "evt-beach",
        status: "confirmed",
        location: "4 Beach Rd",
        summary: "4 Beach Road_Schedule Created",
        start: { dateTime: "2026-12-09T10:00:00+11:00" },
      }],
    });
  }) as typeof fetch;
  const query = (async () => [
    { visit_id: "v1", job_id: "job-1", visit_date: "2026-12-08", visit_time: "09:00", event_id: "evt-kept", position: 1, business: "emoro", address: "12 Smith Street", google_calendar_event_id: "", phones: "0412345678" },
    { visit_id: "v2", job_id: "job-2", visit_date: "2026-12-09", visit_time: "10:00", event_id: "", position: 1, business: "emporo", address: "4 Beach Road", google_calendar_event_id: "", phones: "0422000000" },
    { visit_id: "v3", job_id: "job-3", visit_date: "2026-12-08", visit_time: "11:00", event_id: "", position: 1, business: "emoro", address: "1 Test Street", google_calendar_event_id: "", phones: "0430016655" },
    { visit_id: "v4", job_id: "job-4", visit_date: "2026-12-10", visit_time: "15:00", event_id: "evt-gone", position: 1, business: "emoro", address: "9 Hill Court", google_calendar_event_id: "", phones: "0433000000" },
    { visit_id: "v5", job_id: "job-5", visit_date: "2026-12-21", visit_time: "09:00", event_id: "", position: 1, business: "emoro", address: "9 Hill Court", google_calendar_event_id: "", phones: "0433000000" },
  ]) as Query;
  const preview = await previewCalendarSync({
    query,
    fetchImpl,
    env,
    now: new Date("2026-12-06T02:00:00.000Z"),
    token: "ya29.test",
  });
  assert.equal(preview.written, false);
  assert.equal(preview.live, true);
  assert.deepEqual(preview.visits.map((visit) => [visit.visitId, visit.decision, visit.eventId]), [
    ["v1", "would_update", "evt-kept"],
    ["v2", "would_claim", "evt-beach"],
    ["v3", "skipped", ""],
    ["v4", "would_create", ""],
  ]);
  assert.equal(methods.some((method) => method === "POST" || method === "PATCH" || method === "DELETE"), false);
});

test("a real booking can update the calendar without sending mail when the flag is on", async () => {
  const previous = {
    sync: process.env.CALENDAR_SYNC_ENABLED,
    real: process.env.CALENDAR_SYNC_REAL_JOBS,
    guard: process.env.PLATFORM_TEST_ONLY_JOBS,
    id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
    refresh: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN,
  };
  const sql: string[] = [];
  const query = (async (text: string) => {
    if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    sql.push(text);
    if (text.includes("job_tenants")) return [{ phone: "0412345678" }] as never[];
    if (text.includes("tenant_chases")) return [] as never[];
    if (text.includes("FROM platform.jobs")) return [{ google_calendar_event_id: "", address: "12 Smith Street" }] as never[];
    if (text.includes("job_visits")) return [] as never[];
    return [] as never[];
  }) as Query;
  let mailed = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if ((init?.method ?? "GET") === "GET") return Response.json({ items: [] });
    return Response.json({ id: "evt-new" });
  }) as typeof fetch;
  const booking = {
    query,
    jobId: "job-1",
    business: "emoro" as const,
    action: "book" as const,
    date: "2026-12-08",
    time: "09:00",
    notify: true,
    phone: "0412345678",
    address: "12 Smith Street",
    tenantName: "Alex",
    tenantEmail: "alex@example.com",
    pmEmail: "pm@example.com",
    actor: "pat",
    sendMail: async () => {
      mailed += 1;
      return true;
    },
  };
  try {
    delete process.env.CALENDAR_SYNC_REAL_JOBS;
    process.env.CALENDAR_SYNC_ENABLED = "1";
    process.env.PLATFORM_TEST_ONLY_JOBS = "1";
    const blocked = await applyBooking(booking);
    assert.match(blocked.message, /Read only/);
    assert.equal(blocked.mailed, false);
    assert.equal(sql.some((text) => text.includes("UPDATE")), false);
    process.env.CALENDAR_SYNC_REAL_JOBS = "1";
    process.env.GOOGLE_CALENDAR_CLIENT_ID = "cal-client";
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "cal-secret";
    process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "refresh-token-value";
    const saved = await applyBooking(booking);
    assert.equal(saved.ok, true);
    assert.equal(saved.mailed, false);
    assert.equal(saved.status, "");
    assert.match(saved.message, /Nothing was sent/);
    assert.equal(mailed, 0);
    assert.equal(sql.some((text) => text.includes("google_calendar_event_id")), true);
    assert.equal(sql.some((text) => text.includes("job_edits")), false);
  } finally {
    globalThis.fetch = original;
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("CALENDAR_SYNC_ENABLED", previous.sync);
    restore("CALENDAR_SYNC_REAL_JOBS", previous.real);
    restore("PLATFORM_TEST_ONLY_JOBS", previous.guard);
    restore("GOOGLE_CALENDAR_CLIENT_ID", previous.id);
    restore("GOOGLE_CALENDAR_CLIENT_SECRET", previous.secret);
    restore("GOOGLE_CALENDAR_REFRESH_TOKEN", previous.refresh);
  }
});
