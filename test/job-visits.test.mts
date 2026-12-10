import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { introBody, introBookedBody } from "@/lib/jobs-app/intro-email";
import { jobDetailStoredText, jobDetailsBlock } from "@/lib/jobs-app/job-details";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import {
  bookedVisitsParagraph,
  planVisitMail,
  planVisitSteps,
  scheduleUpdatedBody,
  scheduledAtFromVisits,
  type JobVisit,
} from "@/lib/platform/jobs/visits";
import { skippedNotTest } from "@/lib/platform/test-job";

const outdoor: JobVisit = { id: "visit-1", date: "2026-12-07", time: "08:00", place: "outdoor", eventId: "" };
const later: JobVisit = { id: "visit-2", date: "2026-12-09", time: "08:00", place: "", eventId: "" };

test("the first booking email lists every visit and can CC the property manager", () => {
  assert.equal(bookedVisitsParagraph("Wednesday 2 December, around 2:30pm"), "As discussed, we've booked the repair in for Wednesday 2 December, around 2:30pm.");
  const alone = bookedVisitsParagraph("Monday 8 Dec, 8am", [{ id: "one", date: "2026-12-08", time: "08:00", place: "outdoor", eventId: "" }]);
  assert.equal(alone, "As discussed, we've booked the repair in for Monday 8 Dec, 8am. Please note we'll be working outside on this day, so you don't need to be home. If this time doesn't suit you, just reply to this email and we'll work around you.");
  assert.match(bookedVisitsParagraph("Monday 8 Dec, 8am", [{ id: "one", date: "2026-12-08", time: "08:00", place: "roof", eventId: "" }]), /working on the roof/);
  assert.match(scheduleUpdatedBody({ greeting: "Jean", address: "1 Test Street", business: "emoro", visits: [{ id: "one", date: "2026-12-07", time: "08:00", place: "outdoor", eventId: "" }] }), /Monday 7 Dec, 8am\. Please note we'll be working outside/);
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
  assert.equal(noPm?.cc, "pm@agency.com");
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
  assert.match(migration, /detail_area/);
  assert.equal(jobDetailsBlock({}), "");
  assert.equal(jobDetailsBlock({ area: "outside" }).includes("The work should take about"), false);
  assert.equal(jobDetailsBlock({ time: "half" }), "To give you a better idea of what's involved:\n\n• The work should take about half a day.");
  const inspectTime = jobDetailsBlock({ area: "inside", time: "inspect", visits: "2" });
  assert.match(inspectTime, /We'll be working inside the home/);
  assert.match(inspectTime, /We'll need to take a look on site first before we can confirm how long the work will take and how many visits it will need\. Our team will talk it through with you on the day\./);
  assert.equal(inspectTime.includes("2 visits"), false);
  assert.equal(inspectTime.includes("The work should take about"), false);
  const inspectVisits = jobDetailsBlock({ area: "outside", time: "half", visits: "Inspect first" });
  assert.match(inspectVisits, /We'll mainly be working outside/);
  assert.match(inspectVisits, /We'll need to take a look on site first/);
  assert.equal(inspectVisits.includes("half a day"), false);
  assert.equal(jobDetailStoredText("half"), "half");
  assert.equal(jobDetailStoredText("1"), "1");
  assert.equal(jobDetailStoredText("inspect"), "Inspect first");
  assert.equal(jobDetailStoredText("quote"), "Quote first");
  const quoteFirst = jobDetailsBlock({ area: "inside", time: "quote", visits: "2" });
  assert.equal(quoteFirst, [
    "To give you a better idea of what's involved:",
    "",
    "• We'll be working inside the home, so we'll need someone there to let us in.",
    "• We'll first visit to inspect the work and prepare a quote for your property manager to approve. Once it's approved, we'll be in touch to arrange a time for the repair.",
  ].join("\n"));
  assert.equal(quoteFirst.includes("2 visits"), false);
  assert.equal(quoteFirst.includes("take a look on site first"), false);
  const preview = { business: "emoro" as const, brand: "Emoro Building", address: "1 Test Street", pmAgency: "Test Agency", desc: "The kitchen tap is dripping.", tenants: [{ name: "Jean", email: "jean@example.com" }] };
  const plain = introBody(preview, "Jean");
  assert.equal(plain.includes("To give you a better idea"), false);
  const withDetails = introBody(preview, "Jean", { area: "inside", time: "hours", visits: "1" });
  const descAt = withDetails.indexOf("The kitchen tap is dripping.");
  const blockAt = withDetails.indexOf("To give you a better idea of what's involved:");
  const tradieAt = withDetails.indexOf("Our tradie will be in touch soon");
  assert.equal(descAt < blockAt && blockAt < tradieAt, true);
  assert.match(withDetails, /We'll be working inside the home/);
  assert.match(withDetails, /about 1–2 hours/);
  assert.match(withDetails, /It should only need one visit/);
  const booked = introBookedBody(preview, "Jean", "Monday 7 Dec, 8am", bookedVisitsParagraph("Monday 7 Dec, 8am", [
    { id: "a", date: "2026-12-07", time: "08:00", place: "", eventId: "" },
    { id: "b", date: "2026-12-09", time: "08:00", place: "outdoor", eventId: "" },
  ]), { area: "outside", time: "half", visits: "2" });
  assert.match(booked, /Monday 7 Dec, 8am\nWednesday 9 Dec, 8am\. Please note we'll be working outside/);
  assert.match(booked, /We'll mainly be working outside/);
  assert.match(booked, /about half a day/);
  assert.match(booked, /It'll likely need 2 visits/);
  assert.equal(booked.indexOf("The kitchen tap is dripping.") < booked.indexOf("To give you a better idea"), true);
  const runner = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");
  assert.match(runner, /020_platform_job_visits.sql/);
});
