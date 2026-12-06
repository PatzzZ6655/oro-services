import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { proposedHourlyChaseCron } from "@/lib/job-status/keys";
import { calendarAuthUrl, calendarConnectAllowed, calendarRedirectUri } from "@/lib/platform/calendar/consent";
import { applyCalendarPlan, calendarEventsScope, calendarOAuthClient, calendarSyncEnabled, googleEventResource, realCalendarEventId } from "@/lib/platform/calendar/write";

const calendarId = "c_test@group.calendar.google.com";

function payload(extra: Record<string, string> = {}): Record<string, string> {
  return {
    action: "create",
    calendar: calendarId,
    summary: "TEST 1 Test Street_Schedule Created",
    location: "TEST 1 Test Street",
    start: "2026-12-04",
    end: "2026-12-05",
    allDay: "true",
    description: "visit",
    colorId: "6",
    reminderMethod: "popup",
    reminderMinutes: "60",
    phone: "0430016655",
    ...extra,
  };
}

test("calendar sync stays off without the switch and does not use the live automation flag", async () => {
  let calls = 0;
  const skipped = await applyCalendarPlan(payload(), (async () => {
    calls += 1;
    return new Response("no");
  }) as typeof fetch, { CALENDAR_SYNC_ENABLED: "", PLATFORM_AUTOMATION_LIVE: "1", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh" });
  assert.equal(calendarSyncEnabled({}), false);
  assert.equal(calendarSyncEnabled({ CALENDAR_SYNC_ENABLED: "1" }), true);
  assert.equal(skipped.created, false);
  assert.equal(skipped.action, "skipped");
  assert.equal(calls, 0);
  assert.equal(realCalendarEventId("shadow-work-abc"), "");
});

test("a date-only visit is inserted as an all-day event and a later change is patched", async () => {
  const body = googleEventResource(payload());
  assert.deepEqual(body.start, { date: "2026-12-04" });
  assert.deepEqual(body.end, { date: "2026-12-05" });
  const timed = googleEventResource(payload({ allDay: "", start: "2026-12-04T09:00:00+11:00", end: "2026-12-04T10:00:00+11:00", event: "evt-1", action: "update" }));
  assert.deepEqual(timed.start, { dateTime: "2026-12-04T09:00:00+11:00", timeZone: "Australia/Melbourne" });
  const seen: { url: string; method: string; body: string }[] = [];
  const env = { CALENDAR_SYNC_ENABLED: "1", GOOGLE_CALENDAR_CLIENT_ID: "cal-client", GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret", GOOGLE_CLIENT_ID: "staff-client", GOOGLE_CLIENT_SECRET: "staff-secret", GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value" };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : "";
    seen.push({ url, method: init?.method ?? "GET", body });
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    return Response.json({ id: url.includes("/events/") ? "evt-1" : "evt-new" });
  }) as typeof fetch;
  const inserted = await applyCalendarPlan(payload(), fetchImpl, env);
  assert.equal(inserted.action, "insert");
  assert.equal(inserted.created, true);
  assert.equal(inserted.eventId, "evt-new");
  assert.match(seen[1]?.url ?? "", /\/calendars\/c_test%40group\.calendar\.google\.com\/events$/);
  assert.equal(seen[1]?.method, "POST");
  assert.equal(seen.some((call) => call.body.includes("refresh-token-value") && call.url.includes("calendar/v3")), false);
  assert.match(seen[0]?.body ?? "", /client_id=cal-client/);
  assert.equal((seen[0]?.body ?? "").includes("staff-secret"), false);
  const patched = await applyCalendarPlan(payload({ event: "evt-1", action: "update", summary: "TEST 1 Test Street_Schedule Updated" }), fetchImpl, env);
  assert.equal(patched.action, "patch");
  assert.equal(patched.created, false);
  assert.equal(patched.eventId, "evt-1");
  assert.equal(seen.at(-1)?.method, "PATCH");
  assert.match(seen.at(-1)?.url ?? "", /\/events\/evt-1$/);
});

test("calendar consent uses the staff client and does not change login scopes", async () => {
  const previous = process.env.INTERNAL_SESSION_SECRET;
  const client = process.env.GOOGLE_CLIENT_ID;
  const calendarIdEnv = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  process.env.INTERNAL_SESSION_SECRET = "session-secret-value";
  process.env.GOOGLE_CLIENT_ID = "staff-client-id";
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "calendar-client-id";
  const auth = await calendarAuthUrl("https://www.orosvc.com", "owner@example.com");
  const url = new URL(auth.url);
  assert.equal(url.searchParams.get("client_id"), "calendar-client-id");
  delete process.env.GOOGLE_CALENDAR_CLIENT_ID;
  assert.equal(calendarOAuthClient().clientId, "staff-client-id");
  assert.equal(calendarConnectAllowed("owner@example.com", "owner@example.com,staff@example.com"), true);
  assert.equal(calendarConnectAllowed("staff@example.com", "owner@example.com,staff@example.com"), false);
  assert.equal(url.searchParams.get("scope"), calendarEventsScope);
  assert.equal(url.searchParams.get("redirect_uri"), calendarRedirectUri);
  assert.equal(url.searchParams.get("include_granted_scopes"), "false");
  assert.equal(url.searchParams.get("access_type"), "offline");
  const login = readFileSync(new URL("../src/lib/auth/google.ts", import.meta.url), "utf8");
  const jobs = readFileSync(new URL("../src/lib/jobs-app/google.ts", import.meta.url), "utf8");
  assert.match(login, /CALLBACK_PATH = "\/internal\/auth\/google\/callback"/);
  assert.match(login, /scope", "openid email"/);
  assert.match(jobs, /scope", "openid email profile"/);
  assert.equal(login.includes("calendar.events"), false);
  assert.equal(jobs.includes("calendar.events"), false);
  const cron = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.equal(cron.crons.length, 1);
  assert.equal(cron.crons[0]?.schedule, "0 7 * * *");
  assert.equal(proposedHourlyChaseCron.enabled, false);
  assert.match(proposedHourlyChaseCron.hobby, /Hobby/);
  assert.match(proposedHourlyChaseCron.openClaw, /0 \* \* \* \*/);
  if (previous === undefined) delete process.env.INTERNAL_SESSION_SECRET;
  else process.env.INTERNAL_SESSION_SECRET = previous;
  if (client === undefined) delete process.env.GOOGLE_CLIENT_ID;
  else process.env.GOOGLE_CLIENT_ID = client;
  if (calendarIdEnv === undefined) delete process.env.GOOGLE_CALENDAR_CLIENT_ID;
  else process.env.GOOGLE_CALENDAR_CLIENT_ID = calendarIdEnv;
});
