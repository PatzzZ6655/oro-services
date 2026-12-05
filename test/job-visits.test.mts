import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { introBody } from "@/lib/jobs-app/intro-email";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import {
  bookedVisitsParagraph,
  planVisitMail,
  planVisitSteps,
  scheduledAtFromVisits,
  type JobVisit,
} from "@/lib/platform/jobs/visits";
import { skippedNotTest } from "@/lib/platform/test-job";

const outdoor: JobVisit = { id: "visit-1", date: "2026-12-07", time: "08:00", place: "outdoor", eventId: "" };
const later: JobVisit = { id: "visit-2", date: "2026-12-09", time: "08:00", place: "", eventId: "" };

test("the first booking email lists every visit and can CC the property manager", () => {
  assert.equal(bookedVisitsParagraph("Wednesday 2 December, around 2:30pm"), "As discussed, we've booked the repair in for Wednesday 2 December, around 2:30pm.");
  const paragraph = bookedVisitsParagraph("Monday 7 Dec, 8am", [outdoor, later]);
  assert.match(paragraph, /Monday 7 Dec, 8am/);
  assert.match(paragraph, /Wednesday 9 Dec, 8am/);
  assert.match(paragraph, /working outside on this day/);
  assert.equal(paragraph.includes("on the roof"), false);
  const mail = planVisitMail({
    before: [],
    next: [outdoor, later],
    business: "emoro",
    address: "1 Test Street",
    greeting: "Jean",
    tenantEmail: "jean@example.com",
    pmEmail: "pm@agency.com",
    description: "A dripping tap",
    ccPm: true,
    notify: false,
  });
  assert.equal(mail?.sends, false);
  assert.equal(mail?.cc, "pm@agency.com");
  assert.match(mail?.body ?? "", /Monday 7 Dec, 8am/);
  assert.match(mail?.body ?? "", /Wednesday 9 Dec, 8am/);
  assert.match(mail?.body ?? "", /working outside on this day/);
  assert.match(mail?.body ?? "", /https:\/\/orosvc.com\/terms/);
  const noPm = planVisitMail({
    before: [],
    next: [outdoor, later],
    business: "emoro",
    address: "1 Test Street",
    greeting: "Jean",
    tenantEmail: "jean@example.com",
    pmEmail: "pm@agency.com",
    ccPm: false,
    notify: true,
  });
  assert.equal(noPm?.cc, "");
  assert.match(introBody({ business: "emoro", brand: "Emoro Building", address: "1 Test Street", pmAgency: "", desc: "Leak", tenants: [] }, "Jean"), /Our tradie will be in touch soon/);
});

test("a later visit change emails the tenant only when notify is on", () => {
  const before = [outdoor, later];
  const next = [outdoor, { ...later, time: "09:30" }];
  const quiet = planVisitMail({
    before,
    next,
    business: "emoro",
    address: "1 Test Street",
    greeting: "Jean",
    tenantEmail: "jean@example.com",
    pmEmail: "pm@agency.com",
    ccPm: true,
    notify: false,
  });
  assert.equal(quiet, null);
  const sent = planVisitMail({
    before,
    next,
    business: "emoro",
    address: "1 Test Street",
    greeting: "Jean",
    tenantEmail: "jean@example.com",
    pmEmail: "pm@agency.com",
    ccPm: true,
    notify: true,
  });
  assert.equal(sent?.sends, false);
  assert.equal(sent?.cc, "");
  assert.equal(sent?.to, "jean@example.com");
  assert.match(sent?.subject ?? "", /Schedule Updated/);
  assert.match(sent?.body ?? "", /Monday 7 Dec, 8am/);
  assert.match(sent?.body ?? "", /Wednesday 9 Dec, 9:30am/);
  assert.match(sent?.body ?? "", /working outside on this day/);
  const roof = planVisitMail({
    before,
    next: [{ ...outdoor, place: "roof" }, later],
    business: "emoro",
    address: "1 Test Street",
    greeting: "Jean",
    tenantEmail: "jean@example.com",
    pmEmail: "pm@agency.com",
    ccPm: true,
    notify: true,
  });
  assert.match(roof?.body ?? "", /working on the roof on this day/);
});

test("each visit gets its own calendar event and a removed visit is deleted", async () => {
  const steps = planVisitSteps({
    before: [{ ...later, eventId: "evt-old" }],
    next: [{ ...later, id: "visit-3", date: "2026-12-11", time: "08:00" }, { ...later, time: "09:00" }],
    business: "emoro",
    address: "1 Test Street",
    jobId: "job",
    phone: "0430016655",
  });
  assert.equal(steps.filter((step) => step.change === "insert").length, 1);
  assert.equal(steps.filter((step) => step.change === "patch").length, 1);
  assert.equal(steps.filter((step) => step.change === "delete").length, 0);
  const removed = planVisitSteps({
    before: [{ ...later, eventId: "evt-old" }],
    next: [],
    business: "emoro",
    address: "1 Test Street",
    jobId: "job",
    phone: "0430016655",
  });
  assert.equal(removed[0]?.change, "delete");
  assert.equal(removed[0]?.payload?.action, "delete");
  assert.equal(scheduledAtFromVisits([outdoor, later]), "2026-12-07T08:00");

  let calls = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    calls += 1;
    if (String(input).includes("oauth2")) return Response.json({ access_token: "ya29.test" });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const heard: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => {
    heard.push(args.map(String).join(" "));
  };
  const env = {
    CALENDAR_SYNC_ENABLED: "1",
    GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
    GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
  };
  try {
    const skipped = await applyCalendarPlan({ ...removed[0]!.payload!, phone: "0400111222" }, fetchImpl, env);
    assert.equal(skipped.reason, skippedNotTest);
    assert.equal(calls, 0);
    const deleted = await applyCalendarPlan({ ...removed[0]!.payload!, phone: "0430016655" }, fetchImpl, env);
    assert.equal(deleted.action, "delete");
    assert.equal(calls, 2);
  } finally {
    console.info = info;
  }
  const migration = readFileSync(new URL("../db/migrations/020_platform_job_visits.sql", import.meta.url), "utf8");
  assert.equal(/\bDROP\b/i.test(migration), false);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform.job_visits/);
  const runner = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");
  assert.match(runner, /020_platform_job_visits.sql/);
});
