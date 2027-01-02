import assert from "node:assert/strict";
import test from "node:test";
import { applyBooking } from "@/lib/job-status/booking-apply";
import { replaceStoredVisits } from "@/lib/job-status/visit-for";
import type { Query } from "@/lib/jobs/queries";
import { pickClaim, resolveClaim, type ListedEvent } from "@/lib/platform/calendar/claim";

const phone = "0430016655";
const jobId = "job-same-day";
const address = "TEST 1 Test Street";

type VisitRow = {
  id: string;
  visit_date: string;
  visit_time: string;
  event_id: string;
  audience: string;
  neighbour_email: string;
  mention_tenant: boolean;
  position: number;
};

type CalendarEvent = {
  id: string;
  status: string;
  location: string;
  summary: string;
  start: string;
};

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function visit(id: string, date: string, time: string, eventId: string, position: number): VisitRow {
  return { id, visit_date: date, visit_time: time, event_id: eventId, audience: "tenant", neighbour_email: "", mention_tenant: false, position };
}

function memory(input: { visits: VisitRow[]; scheduled?: string; eventId?: string; failVisitWrite?: boolean; failVisitRead?: boolean }) {
  const state = {
    visits: input.visits.map((row) => ({ ...row })),
    scheduled: input.scheduled ?? "",
    eventId: input.eventId ?? "",
    failVisitWrite: input.failVisitWrite === true,
    failVisitRead: input.failVisitRead === true,
  };
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    if (text.includes("ALTER TABLE platform.job_visits")) return [] as never[];
    if (text.includes("job_tenants")) return [{ phone }] as never[];
    if (text.includes("tenant_chases") && text.includes("SELECT")) return [] as never[];
    if (text.includes("FROM platform.jobs") && text.includes("SELECT")) {
      return [{
        scheduled_at: state.scheduled,
        google_calendar_event_id: state.eventId,
        address,
        status: "Scheduled",
        emergency: false,
        mailed: "",
        thread: "",
      }] as never[];
    }
    if (text.includes("FROM platform.job_edits")) return [] as never[];
    if (text.includes("SELECT") && text.includes("platform.job_visits")) {
      if (state.failVisitRead) throw new Error("visit read failed");
      return state.visits.map((row) => ({ ...row })) as never[];
    }
    if (text.includes("platform.job_visits") && (text.includes("INSERT") || text.includes("DELETE"))) {
      if (state.failVisitWrite) throw new Error("visit write failed");
      if (text.includes("INSERT INTO platform.job_visits") && text.includes("DELETE FROM platform.job_visits")) {
        const columns = text.includes("audience");
        const stride = columns ? 8 : 5;
        const next: VisitRow[] = [];
        for (let index = 1; index < params.length; index += stride) {
          next.push({
            id: String(params[index]),
            position: Number(params[index + 1]),
            visit_date: String(params[index + 2]),
            visit_time: String(params[index + 3]),
            event_id: String(params[index + 4]),
            audience: columns ? String(params[index + 5] ?? "tenant") : "tenant",
            neighbour_email: columns ? String(params[index + 6] ?? "") : "",
            mention_tenant: columns ? params[index + 7] === true : false,
          });
        }
        state.visits = next;
        return [] as never[];
      }
      if (text.includes("DELETE FROM platform.job_visits") && !text.includes("INSERT")) {
        if (text.includes("WHERE id =")) state.visits = state.visits.filter((row) => row.id !== params[0]);
        else state.visits = [];
        return [] as never[];
      }
    }
    if (text.includes("UPDATE platform.jobs SET google_calendar_event_id")) {
      state.eventId = String(params[1] ?? "");
    }
    if (text.includes("scheduled_at")) state.scheduled = String(params[1] ?? state.scheduled);
    return [] as never[];
  }) as Query;
  return { query, state };
}

function calendar(input: { events?: CalendarEvent[]; failWrite?: boolean }) {
  const events = new Map((input.events ?? []).map((event) => [event.id, { ...event }]));
  const posts: string[] = [];
  const patches: string[] = [];
  const deletes: string[] = [];
  let created = 0;
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if (href.includes("api.notion.com")) return Response.json({ ok: true });
    if (method === "GET" && href.includes("/events/")) {
      const id = decodeURIComponent(href.split("/events/")[1] ?? "");
      const found = events.get(id);
      if (!found) return new Response("missing", { status: 404 });
      return Response.json({ id: found.id, status: found.status });
    }
    if (method === "GET") {
      return Response.json({
        items: [...events.values()].map((event) => ({
          id: event.id,
          status: event.status,
          location: event.location,
          summary: event.summary,
          start: { dateTime: event.start },
        })),
      });
    }
    if (input.failWrite) return new Response("no", { status: 500 });
    if (method === "POST" && href.includes("/events") && !href.includes("/events/")) {
      created += 1;
      const id = `evt-new-${created}`;
      const body = JSON.parse(String(init?.body ?? "{}")) as { location?: string; summary?: string; start?: { dateTime?: string; date?: string } };
      events.set(id, {
        id,
        status: "confirmed",
        location: body.location ?? address,
        summary: body.summary ?? address,
        start: body.start?.dateTime ?? `${body.start?.date ?? ""}T00:00:00+11:00`,
      });
      posts.push(id);
      return Response.json({ id });
    }
    if (method === "PATCH") {
      const id = decodeURIComponent(href.split("/events/")[1] ?? "");
      patches.push(id);
      const body = JSON.parse(String(init?.body ?? "{}")) as { start?: { dateTime?: string } };
      const current = events.get(id);
      if (current && body.start?.dateTime) current.start = body.start.dateTime;
      return Response.json({ id });
    }
    if (method === "DELETE") {
      const id = decodeURIComponent(href.split("/events/")[1] ?? "");
      deletes.push(id);
      events.delete(id);
      return new Response(null, { status: 204 });
    }
    return new Response("no", { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, events, posts, patches, deletes };
}

function booking(query: Query, extra: Record<string, unknown> = {}) {
  return {
    query,
    jobId,
    business: "emoro" as const,
    action: "change" as const,
    date: "2026-12-08",
    time: "11:00",
    notify: false,
    phone,
    address,
    tenantName: "Test",
    tenantEmail: "zhuyubskl@gmail.com",
    pmEmail: "zhuyubskl@hotmail.com",
    actor: "pat",
    visitFor: "none" as const,
    ...extra,
  };
}

async function withCalendar<T>(fetchImpl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const previous = {
    sync: process.env.CALENDAR_SYNC_ENABLED,
    guard: process.env.PLATFORM_TEST_ONLY_JOBS,
    mail: process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL,
    id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
    refresh: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN,
    notion: process.env.NOTION_TOKEN,
    real: process.env.CALENDAR_SYNC_REAL_JOBS,
  };
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  process.env.CALENDAR_SYNC_ENABLED = "1";
  process.env.PLATFORM_TEST_ONLY_JOBS = "1";
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "cal-client";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "cal-secret";
  process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "refresh-token-value";
  delete process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL;
  delete process.env.NOTION_TOKEN;
  delete process.env.CALENDAR_SYNC_REAL_JOBS;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
    restore("CALENDAR_SYNC_ENABLED", previous.sync);
    restore("PLATFORM_TEST_ONLY_JOBS", previous.guard);
    restore("PLATFORM_NATIVE_SCHEDULE_EMAIL", previous.mail);
    restore("GOOGLE_CALENDAR_CLIENT_ID", previous.id);
    restore("GOOGLE_CALENDAR_CLIENT_SECRET", previous.secret);
    restore("GOOGLE_CALENDAR_REFRESH_TOKEN", previous.refresh);
    restore("NOTION_TOKEN", previous.notion);
    restore("CALENDAR_SYNC_REAL_JOBS", previous.real);
  }
}

test("editing the second same-day visit updates that visit's event only", async () => {
  const db = memory({
    visits: [
      visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1),
      visit(`${jobId}-visit-2`, "2026-12-08", "11:00", "evt-2", 2),
    ],
    eventId: "evt-1",
    scheduled: "2026-12-08T09:00",
  });
  const cal = calendar({
    events: [
      { id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" },
      { id: "evt-2", status: "confirmed", location: address, summary: address, start: "2026-12-08T11:00:00+11:00" },
    ],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { visitId: `${jobId}-visit-2`, time: "15:00" }));
    assert.equal(saved.ok, true);
    assert.deepEqual(cal.patches, ["evt-2"]);
    assert.equal(cal.posts.length, 0);
    assert.equal(db.state.visits[0]?.event_id, "evt-1");
    assert.equal(db.state.visits[0]?.visit_time, "09:00");
    assert.equal(db.state.visits[1]?.event_id, "evt-2");
    assert.equal(db.state.visits[1]?.visit_time, "15:00");
    assert.equal(db.state.eventId, "evt-1");
  });
});

test("adding a same-day visit stores the new event on the new visit", async () => {
  const db = memory({
    visits: [visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1)],
    eventId: "evt-1",
    scheduled: "2026-12-08T09:00",
  });
  const cal = calendar({
    events: [{ id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" }],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { action: "add", time: "11:00" }));
    assert.equal(saved.ok, true);
    assert.equal(cal.posts.length, 1);
    assert.equal(cal.patches.includes("evt-1"), false);
    assert.equal(db.state.visits.length, 2);
    assert.equal(db.state.visits[0]?.event_id, "evt-1");
    assert.equal(db.state.visits[0]?.visit_time, "09:00");
    assert.equal(db.state.visits[1]?.visit_time, "11:00");
    assert.equal(db.state.visits[1]?.event_id, cal.posts[0]);
    assert.equal(db.state.eventId, "evt-1");
  });
});

test("cancelling the second same-day visit leaves the first visit and its event", async () => {
  const db = memory({
    visits: [
      visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1),
      visit(`${jobId}-visit-2`, "2026-12-08", "11:00", "evt-2", 2),
    ],
    eventId: "evt-1",
    scheduled: "2026-12-08T09:00",
  });
  const cal = calendar({
    events: [
      { id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" },
      { id: "evt-2", status: "confirmed", location: address, summary: address, start: "2026-12-08T11:00:00+11:00" },
    ],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { action: "cancel", visitId: `${jobId}-visit-2`, date: "2026-12-08", time: "11:00" }));
    assert.equal(saved.ok, true);
    assert.deepEqual(cal.deletes, ["evt-2"]);
    assert.equal(db.state.visits.length, 1);
    assert.equal(db.state.visits[0]?.id, `${jobId}-visit-1`);
    assert.equal(db.state.visits[0]?.event_id, "evt-1");
    assert.equal(cal.events.has("evt-1"), true);
  });
});

test("a legacy single visit without a per-visit event id still updates the job event", async () => {
  const db = memory({
    visits: [],
    eventId: "evt-legacy",
    scheduled: "2026-12-08T09:00",
  });
  const cal = calendar({
    events: [{ id: "evt-legacy", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" }],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { visitId: "visit-1", time: "10:00" }));
    assert.equal(saved.ok, true);
    assert.deepEqual(cal.patches, ["evt-legacy"]);
    assert.equal(cal.posts.length, 0);
    assert.equal(db.state.visits.length, 1);
    assert.equal(db.state.visits[0]?.event_id, "evt-legacy");
    assert.equal(db.state.eventId, "evt-legacy");
  });
});

test("multiple visits without an explicit identity never change or cancel the first visit",async()=>{
 const db=memory({visits:[visit(`${jobId}-visit-1`,"2026-12-08","09:00","evt-1",1),visit(`${jobId}-visit-2`,"2026-12-08","11:00","evt-2",2)],eventId:"evt-1"});
 const cal=calendar({events:[]});
 await withCalendar(cal.fetchImpl,async()=>{
  for(const action of ["change","cancel"] as const){
   const saved=await applyBooking(booking(db.query,{action,time:"15:00",visitId:""}));
   assert.equal(saved.ok,false);assert.match(saved.message,/Choose a visit/);
  }
  assert.equal(cal.patches.length,0);
  assert.equal(db.state.visits.length,2);assert.equal(db.state.visits[0]?.visit_time,"09:00");
 });
});
test("an unknown visit id does not change the first visit", async () => {
  const db = memory({
    visits: [
      visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1),
      visit(`${jobId}-visit-2`, "2026-12-08", "11:00", "evt-2", 2),
    ],
    eventId: "evt-1",
  });
  const cal = calendar({
    events: [
      { id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" },
      { id: "evt-2", status: "confirmed", location: address, summary: address, start: "2026-12-08T11:00:00+11:00" },
    ],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { visitId: "missing-visit", time: "15:00" }));
    assert.equal(saved.ok, false);
    assert.match(saved.message, /Choose a visit/);
    assert.equal(cal.patches.length, 0);
    assert.equal(db.state.visits[0]?.visit_time, "09:00");
    assert.equal(db.state.visits[1]?.visit_time, "11:00");
  });
});

test("a failed calendar write is not reported as saved and does not change visits", async () => {
  const db = memory({
    visits: [
      visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1),
      visit(`${jobId}-visit-2`, "2026-12-08", "11:00", "evt-2", 2),
    ],
    eventId: "evt-1",
  });
  const cal = calendar({
    failWrite: true,
    events: [
      { id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" },
      { id: "evt-2", status: "confirmed", location: address, summary: address, start: "2026-12-08T11:00:00+11:00" },
    ],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { visitId: `${jobId}-visit-2`, time: "15:00" }));
    assert.equal(saved.ok, false);
    assert.match(saved.message, /calendar was not updated/i);
    assert.match(saved.message, /booking was not saved/i);
    assert.equal(db.state.visits[1]?.visit_time, "11:00");
    assert.equal(db.state.visits[1]?.event_id, "evt-2");
  });
});

test("a failed visit write keeps the existing visits and says the calendar was updated", async () => {
  const db = memory({
    visits: [
      visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1),
      visit(`${jobId}-visit-2`, "2026-12-08", "11:00", "evt-2", 2),
    ],
    eventId: "evt-1",
    failVisitWrite: true,
  });
  const cal = calendar({
    events: [
      { id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" },
      { id: "evt-2", status: "confirmed", location: address, summary: address, start: "2026-12-08T11:00:00+11:00" },
    ],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { visitId: `${jobId}-visit-2`, time: "15:00" }));
    assert.equal(saved.ok, false);
    assert.match(saved.message, /calendar was updated/i);
    assert.match(saved.message, /booking was not saved/i);
    assert.equal(db.state.visits.length, 2);
    assert.equal(db.state.visits[0]?.event_id, "evt-1");
    assert.equal(db.state.visits[1]?.visit_time, "11:00");
    db.state.failVisitWrite = false;
    const retried = await applyBooking(booking(db.query, { visitId: `${jobId}-visit-2`, time: "15:00" }));
    assert.equal(retried.ok, true);
    assert.equal(cal.posts.length, 0);
    assert.equal(db.state.visits[1]?.visit_time, "15:00");
    assert.equal(db.state.visits[1]?.event_id, "evt-2");
  });
});

test("retrying an add after a failed visit write claims the event already created", async () => {
  const db = memory({
    visits: [visit(`${jobId}-visit-1`, "2026-12-08", "09:00", "evt-1", 1)],
    eventId: "evt-1",
    failVisitWrite: true,
  });
  const cal = calendar({
    events: [{ id: "evt-1", status: "confirmed", location: address, summary: address, start: "2026-12-08T09:00:00+11:00" }],
  });
  await withCalendar(cal.fetchImpl, async () => {
    const saved = await applyBooking(booking(db.query, { action: "add", time: "14:00" }));
    assert.equal(saved.ok, false);
    assert.match(saved.message, /calendar was updated/i);
    assert.equal(cal.posts.length, 1);
    assert.equal(db.state.visits.length, 1);
    db.state.failVisitWrite = false;
    const retried = await applyBooking(booking(db.query, { action: "add", time: "14:00" }));
    assert.equal(retried.ok, true);
    assert.equal(cal.posts.length, 1);
    assert.equal(db.state.visits.length, 2);
    assert.equal(db.state.visits[1]?.event_id, cal.posts[0]);
  });
});

test("replaceStoredVisits does not drop visits when the write fails", async () => {
  const visits = [
    { id: "v1", date: "2026-12-08", time: "09:00", eventId: "evt-1", audience: "tenant" as const, neighbourEmail: "", mentionTenant: false },
    { id: "v2", date: "2026-12-08", time: "11:00", eventId: "evt-2", audience: "tenant" as const, neighbourEmail: "", mentionTenant: false },
  ];
  let stored = visits.map((row) => ({ ...row }));
  const query = (async (text: string) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    if (text.includes("DELETE FROM platform.job_visits") && !text.includes("INSERT")) {
      stored = [];
      return [];
    }
    if (text.includes("INSERT INTO platform.job_visits")) throw new Error("write failed");
    return [];
  }) as Query;
  await assert.rejects(() => replaceStoredVisits(query, jobId, visits, false));
  assert.equal(stored.length, 2);
});

test("a visit does not claim a calendar event already owned by a sibling visit", async () => {
  const listed: ListedEvent[] = [
    { id: "evt-1", status: "confirmed", location: address, summary: address, startMs: Date.parse("2026-12-08T09:00:00+11:00"), allDay: false, date: "2026-12-08" },
  ];
  assert.equal(pickClaim(listed, address, "2026-12-08T09:05:00+11:00", false)?.id, "evt-1");
  assert.equal(pickClaim(listed, address, "2026-12-08T09:05:00+11:00", false, ["evt-1"]), null);
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    if (method === "GET" && href.includes("/events/")) return Response.json({ id: "evt-1", status: "confirmed" });
    return Response.json({
      items: [{ id: "evt-1", status: "confirmed", location: address, summary: address, start: { dateTime: "2026-12-08T09:00:00+11:00" } }],
    });
  }) as typeof fetch;
  const claimed = await resolveClaim({
    calendarId: "cal",
    eventId: "",
    address,
    start: "2026-12-08T09:05:00+11:00",
    allDay: false,
    token: "token",
    fetchImpl,
    excludeEventIds: ["evt-1"],
  });
  assert.notEqual(claimed, "error");
  if (claimed !== "error") assert.equal(claimed.eventId, "");
});
