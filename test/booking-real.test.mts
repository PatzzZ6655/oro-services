import assert from "node:assert/strict";
import test from "node:test";
import { applyBooking } from "@/lib/job-status/booking-apply";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";
import { planStatusEdit } from "@/lib/job-status/edit";
import type { Query } from "@/lib/jobs/queries";

const testPhone = "0430016655";
const realPhone = "0412345678";
const jobId = "e2a99c4d87e94f3da99f35d777781c32";

type VisitRow = {
  id: string;
  visit_date: string;
  visit_time: string;
  event_id: string;
  audience?: string;
  neighbour_email?: string;
  mention_tenant?: boolean;
};

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function bookingQuery(input: {
  phone: string;
  status?: string;
  scheduled?: string;
  eventId?: string;
  visits?: VisitRow[];
  sql: string[];
}): Query {
  return (async (text: string) => {
    if (text.includes("n.nspname='workflow_rel' AND c.relname='receipt'")) return [{columns:0,receipt:false}] as never[];
    input.sql.push(text);
    if (text.includes("job_tenants")) return [{ phone: input.phone }] as never[];
    if (text.includes("tenant_chases") && text.includes("SELECT")) return [] as never[];
    if (text.includes("FROM platform.jobs")) {
      return [{
        scheduled_at: input.scheduled ?? "",
        google_calendar_event_id: input.eventId ?? "",
        address: "12 Smith Street",
        status: input.status ?? "Contacting Tenant 1",
        emergency: false,
      }] as never[];
    }
    if (text.includes("SELECT") && text.includes("platform.job_visits")) return (input.visits ?? []) as never[];
    return [] as never[];
  }) as Query;
}

test("applyBooking saves a real job when PLATFORM_REAL_CALENDAR is 1, and refuses it when the flag is off", async () => {
  const previous = {
    calendar: process.env.PLATFORM_REAL_CALENDAR,
    sync: process.env.CALENDAR_SYNC_ENABLED,
    guard: process.env.PLATFORM_TEST_ONLY_JOBS,
    mail: process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL,
    token: process.env.NOTION_TOKEN,
    id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
    refresh: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN,
  };
  const sql: string[] = [];
  const sent: { to: string; cc: string }[] = [];
  const visits: VisitRow[] = [];
  const query = bookingQuery({ phone: realPhone, sql, visits });
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("api.notion.com")) return Response.json({ ok: true });
    if (href.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if ((init?.method ?? "GET") === "GET") return Response.json({ items: [] });
    if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ id: "evt-real" });
  }) as typeof fetch;
  const base = {
    query,
    jobId,
    business: "emoro" as const,
    date: "2026-12-08",
    time: "09:00",
    notify: false,
    phone: realPhone,
    address: "12 Smith Street",
    tenantName: "Alex",
    tenantEmail: "alex@example.com",
    pmEmail: "pm@example.com",
    actor: "pat",
    currentStatus: "Contacting Tenant 1",
    visitFor: "tenant" as const,
    sendMail: async (mail: { to: string; cc: string }) => {
      sent.push({ to: mail.to, cc: mail.cc });
      return true;
    },
  };
  try {
    process.env.PLATFORM_TEST_ONLY_JOBS = "1";
    process.env.CALENDAR_SYNC_ENABLED = "1";
    process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL = "1";
    process.env.NOTION_TOKEN = "notion-test-token";
    process.env.GOOGLE_CALENDAR_CLIENT_ID = "cal-client";
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "cal-secret";
    process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "refresh-token-value";
    delete process.env.PLATFORM_REAL_CALENDAR;
    assert.equal(bookingConfirmAllowed(realPhone).allowed, false);
    const refused = await applyBooking({ ...base, action: "book" });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /Read only/);
    assert.equal(sql.some((text) => text.includes("INSERT INTO platform.job_visits")), false);

    process.env.PLATFORM_REAL_CALENDAR = "0";
    const stillOff = await applyBooking({ ...base, action: "book" });
    assert.equal(stillOff.ok, false);

    process.env.PLATFORM_REAL_CALENDAR = "1";
    const booked = await applyBooking({ ...base, action: "book" });
    assert.equal(booked.ok, true);
    assert.equal(booked.mailed, false);
    assert.equal(booked.status, "Scheduled");
    assert.equal(sql.some((text) => text.includes("status_raw")), false);
    assert.match(booked.message, /No email was sent/);
    assert.equal(sql.some((text) => text.includes("INSERT INTO platform.job_visits")), true);
    assert.equal(sent.length, 0);

    visits.splice(0, visits.length, { id: `${jobId}-visit-1`, visit_date: "2026-12-08", visit_time: "09:00", event_id: "evt-real", audience: "tenant" });
    const changed = await applyBooking({ ...base, action: "change", date: "2026-12-09", time: "10:00" });
    assert.equal(changed.ok, true);
    const added = await applyBooking({ ...base, action: "add", date: "2026-12-10", time: "11:00" });
    assert.equal(added.ok, true);
    visits.push({ id: `${jobId}-visit-2`, visit_date: "2026-12-10", visit_time: "11:00", event_id: "evt-real", audience: "tenant" });
    const cancelled = await applyBooking({ ...base, action: "cancel", visitId: `${jobId}-visit-1` });
    assert.equal(cancelled.ok, true);

    const planned = planStatusEdit({
      business: "emoro",
      jobId,
      from: "Contacting Tenant 1",
      to: "Scheduled",
      phone: realPhone,
      env: process.env,
      booking: true,
    });
    assert.equal(planned.ok, true);
    assert.equal(booked.status, "Scheduled");
  } finally {
    globalThis.fetch = original;
    restore("PLATFORM_REAL_CALENDAR", previous.calendar);
    restore("CALENDAR_SYNC_ENABLED", previous.sync);
    restore("PLATFORM_TEST_ONLY_JOBS", previous.guard);
    restore("PLATFORM_NATIVE_SCHEDULE_EMAIL", previous.mail);
    restore("NOTION_TOKEN", previous.token);
    restore("GOOGLE_CALENDAR_CLIENT_ID", previous.id);
    restore("GOOGLE_CALENDAR_CLIENT_SECRET", previous.secret);
    restore("GOOGLE_CALENDAR_REFRESH_TOKEN", previous.refresh);
  }
});

test("a TEST job can still book while PLATFORM_REAL_CALENDAR is off", async () => {
  const previous = {
    calendar: process.env.PLATFORM_REAL_CALENDAR,
    guard: process.env.PLATFORM_TEST_ONLY_JOBS,
    sync: process.env.CALENDAR_SYNC_ENABLED,
  };
  const sql: string[] = [];
  const query = bookingQuery({ phone: testPhone, sql });
  try {
    process.env.PLATFORM_TEST_ONLY_JOBS = "1";
    delete process.env.PLATFORM_REAL_CALENDAR;
    delete process.env.CALENDAR_SYNC_ENABLED;
    assert.equal(bookingConfirmAllowed(testPhone).allowed, true);
    const saved = await applyBooking({
      query,
      jobId: "job-test",
      business: "emoro",
      action: "book",
      date: "2026-12-08",
      time: "09:00",
      notify: false,
      phone: testPhone,
      address: "TEST 1 Test Street",
      tenantName: "Test",
      tenantEmail: "zhuyubskl@gmail.com",
      pmEmail: "zhuyubskl@hotmail.com",
      actor: "pat",
      currentStatus: "Contacting Tenant 1",
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.status, "Scheduled");
  } finally {
    restore("PLATFORM_REAL_CALENDAR", previous.calendar);
    restore("PLATFORM_TEST_ONLY_JOBS", previous.guard);
    restore("CALENDAR_SYNC_ENABLED", previous.sync);
  }
});

test("real-job booking emails only the chosen recipient when Notify tenant is on", async () => {
  const previous = {
    calendar: process.env.PLATFORM_REAL_CALENDAR,
    guard: process.env.PLATFORM_TEST_ONLY_JOBS,
    mail: process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL,
    sync: process.env.CALENDAR_SYNC_ENABLED,
  };
  const sent: { to: string; cc: string; bcc?: string }[] = [];
  const sql: string[] = [];
  const query = bookingQuery({ phone: realPhone, sql });
  const sendMail = async (mail: { to: string; cc: string; bcc?: string }) => {
    sent.push({ to: mail.to, cc: mail.cc, bcc: mail.bcc });
    return true;
  };
  const base = {
    query,
    jobId,
    business: "emoro" as const,
    action: "book" as const,
    date: "2026-12-08",
    time: "09:00",
    phone: realPhone,
    address: "12 Smith Street",
    tenantName: "Alex",
    tenantEmail: "alex@example.com",
    pmEmail: "pm@example.com",
    actor: "pat",
    currentStatus: "Contacting Tenant 1",
    sendMail,
  };
  try {
    process.env.PLATFORM_TEST_ONLY_JOBS = "1";
    process.env.PLATFORM_REAL_CALENDAR = "1";
    process.env.PLATFORM_NATIVE_SCHEDULE_EMAIL = "1";
    delete process.env.CALENDAR_SYNC_ENABLED;

    const quiet = await applyBooking({ ...base, notify: false, visitFor: "tenant" });
    assert.equal(quiet.ok, true);
    assert.equal(quiet.mailed, false);
    assert.equal(sent.length, 0);

    const none = await applyBooking({ ...base, notify: true, visitFor: "none" });
    assert.equal(none.mailed, false);
    assert.equal(sent.length, 0);

    const tenant = await applyBooking({ ...base, notify: true, visitFor: "tenant" });
    assert.equal(tenant.mailed, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, "alex@example.com");
    assert.equal(sent[0]?.to.includes("zhuyubskl@"), false);
    assert.equal((sent[0]?.cc ?? "").includes("zhuyubskl@"), false);

    sent.length = 0;
    const neighbour = await applyBooking({
      ...base,
      notify: false,
      visitFor: "neighbour",
      neighbourEmail: "neighbour@example.com",
    });
    assert.equal(neighbour.mailed, true);
    assert.equal(sent.length, 1);
    const neighbourMail = sent[0];
    assert.equal(neighbourMail?.to, "neighbour@example.com");
    assert.equal(neighbourMail?.cc, "");
    assert.equal((neighbourMail?.to ?? "").includes("alex@example.com"), false);
  } finally {
    restore("PLATFORM_REAL_CALENDAR", previous.calendar);
    restore("PLATFORM_TEST_ONLY_JOBS", previous.guard);
    restore("PLATFORM_NATIVE_SCHEDULE_EMAIL", previous.mail);
    restore("CALENDAR_SYNC_ENABLED", previous.sync);
  }
});
