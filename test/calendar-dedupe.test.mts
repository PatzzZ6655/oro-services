import assert from "node:assert/strict";
import test from "node:test";

import { dedupeCalendar, googleTone, isPlatformCopy, streetKey, type GoogleMatch, type VisitMatch } from "@/lib/jobs-app/calendar-dedupe";
import { calendarViewEnabled, cardsFromRows, googleCards, loadUnscheduled, type CalendarVisitRow } from "@/lib/jobs-app/calendar-feed";
import { readFileSync } from "node:fs";
import type { Query } from "@/lib/jobs/queries";

const start = Date.parse("2026-12-08T00:00:00.000Z");

function visit(patch: Partial<VisitMatch> = {}): VisitMatch {
  return { id: "v1", eventId: "", iCalUID: "", startMs: start, address: "12 Smith Street, Mitcham VIC 3132", allDay: false, ...patch };
}

function event(patch: Partial<GoogleMatch> = {}): GoogleMatch {
  return {
    id: "g1",
    iCalUID: "g1@google.com",
    calendar: "emoro",
    summary: "12 Smith Street_Schedule Created",
    location: "",
    startMs: start,
    endMs: start + 60 * 60 * 1000,
    allDay: false,
    organizerEmail: "",
    creatorEmail: "",
    ...patch,
  };
}

test("a linked Google id is hidden, and a Make title matches the street within 30 minutes", () => {
  assert.equal(streetKey("12A Smith Street, Mitcham"), "12a smith");
  const linked = dedupeCalendar([visit({ eventId: "stored" })], [event({ id: "stored", summary: "Dentist" })]);
  assert.equal(linked.length, 0);
  const make = dedupeCalendar([visit()], [event({ startMs: start + 20 * 60 * 1000 })]);
  assert.equal(make.length, 0);
  const late = dedupeCalendar([visit()], [event({ startMs: start + 40 * 60 * 1000 })]);
  assert.equal(late.length, 1);
});

test("a Bricks invite that matches a visit is hidden, and two unmatched copies keep the one with an address", () => {
  const bricks = event({
    id: "b1",
    iCalUID: "b1@google.com",
    calendar: "primary",
    summary: "Leaking tap",
    location: "12 Smith Street, Mitcham VIC 3132",
    creatorEmail: "reply@bricksandagent.com",
    organizerEmail: "info.emoro@orosvc.com",
  });
  assert.equal(dedupeCalendar([visit({ address: "12 Smith St" })], [bricks]).length, 0);
  const copy = event({ id: "b2", iCalUID: "b2@google.com", summary: "12 Smith Street_Schedule Updated", location: "12 Smith Street, Mitcham" });
  const bare = event({ id: "b3", iCalUID: "b3@google.com", summary: "12 Smith Street_Schedule Created", location: "" });
  const kept = dedupeCalendar([], [bare, copy]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.id, "b2");
});

test("a stored iCalUID hides the event, and a Make title on the personal calendar stays", () => {
  const hidden = dedupeCalendar(
    [visit({ eventId: "", iCalUID: "same@google.com" })],
    [event({ id: "other", iCalUID: "same@google.com", summary: "Dentist" })],
  );
  assert.equal(hidden.length, 0);
  const edge = dedupeCalendar([visit()], [event({ startMs: start + 30 * 60 * 1000 })]);
  assert.equal(edge.length, 0);
  const otherStreet = dedupeCalendar([visit()], [event({ summary: "14 Jones Road_Schedule Created" })]);
  assert.equal(otherStreet.length, 1);
  const personalMakeTitle = event({ id: "pm", calendar: "primary", summary: "12 Smith Street_Schedule Created" });
  assert.equal(dedupeCalendar([visit()], [personalMakeTitle]).length, 1);
  const school = event({ id: "p1", iCalUID: "p1@google.com", calendar: "primary", summary: "School pickup" });
  const dentist = event({ id: "p2", iCalUID: "p2@google.com", calendar: "primary", summary: "Dentist" });
  assert.equal(dedupeCalendar([], [school, dentist]).length, 2);
});

test("an unmatched personal event stays, and a company event keeps its colour", () => {
  const personal = event({ id: "p", calendar: "primary", summary: "School pickup", location: "1 Other Road" });
  const shown = dedupeCalendar([], [personal]);
  assert.equal(shown.length, 1);
  assert.equal(googleTone(shown[0]!, []), "personal");
  const company = event({ id: "c", calendar: "emporo", summary: "Supplier" });
  assert.equal(googleTone(company, []), "emporo");
});

function row(patch: Partial<CalendarVisitRow> = {}): CalendarVisitRow {
  return {
    job_id: "job-1",
    business: "emoro",
    status: "Scheduled",
    contact_state: "has_contact",
    address: "12 Smith Street",
    title: "Tap",
    tenants: "TEST Lumi\t0430016655",
    schedule_name: "",
    schedule_phone: "",
    job_event: "",
    scheduled_end: "",
    visit_id: "visit-1",
    visit_date: "2026-12-08",
    visit_time: "09:00",
    visit_event: "",
    position: "1",
    ...patch,
  };
}

test("the calendar flag is off unless it is exactly 1", () => {
  assert.equal(calendarViewEnabled({}), false);
  assert.equal(calendarViewEnabled({ PLATFORM_NATIVE_CALENDAR_VIEW: "true" }), false);
  assert.equal(calendarViewEnabled({ PLATFORM_NATIVE_CALENDAR_VIEW: "1" }), true);
});

test("company calendar events stay on the grid, and real unbooked jobs stay in the tray", async () => {
  const matched = googleCards([visit()], [event({ summary: "Unit 3/936 Station St, Box Hill North_Schedule Updated" })]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0]?.kind, "google");
  assert.match(matched[0]?.title ?? "", /Station St/);
  const personal = event({ id: "p1", calendar: "primary", summary: "School pickup" });
  assert.equal(googleCards([visit({ eventId: "p1" })], [personal]).length, 0);
  const query = (async () => [{
    id: "job-real",
    business: "emoro",
    address: "Unit 3/936 Station St, Box Hill North",
    title: "Station",
    status: "Contacting Tenant 1",
    scheduled: "",
    phones: "0412345678",
    visits: "0",
  }]) as Query;
  assert.equal((await loadUnscheduled(query, false)).length, 1);
  assert.equal((await loadUnscheduled(query, true)).length, 0);
  const route = readFileSync(new URL("../src/app/jobs/api/calendar/route.ts", import.meta.url), "utf8");
  assert.match(route, /cardsFromRows\(rows, false\)/);
  assert.match(route, /loadUnscheduled\(opened\.query, false\)/);
  assert.equal(route.includes("applyBooking"), false);
});

test("a Schedule Updated copy of a visit is hidden, and two different jobs stay separate", () => {
  const startMs = Date.parse("2026-12-14T09:00:00+11:00");
  const boxHill = visit({
    id: "box",
    eventId: "7md4iun298ontv2obv2vqrrr7k",
    address: "Unit 3/936 Station St, Box Hill North",
    startMs,
    company: "emoro",
  });
  const copy = event({
    id: "7md4iun298ontv2obv2vqrrr7k",
    iCalUID: "7md4iun298ontv2obv2vqrrr7k@google.com",
    calendar: "emoro",
    summary: "Unit 3/936 Station St, Box Hill North_Schedule Updated",
    startMs,
    endMs: startMs + 60 * 60 * 1000,
  });
  assert.equal(isPlatformCopy(copy, [boxHill]), true);
  assert.equal(googleCards([boxHill], [copy]).length, 0);
  const byAddress = event({
    id: "other-id",
    iCalUID: "other-id@google.com",
    summary: "unit  3/936 station st, box hill north_Schedule Updated",
    startMs: startMs + 20 * 60 * 1000,
  });
  assert.equal(googleCards([visit({ ...boxHill, eventId: "" })], [byAddress]).length, 0);
  const late = event({ id: "late", iCalUID: "late@google.com", summary: copy.summary, startMs: startMs + 31 * 60 * 1000 });
  assert.equal(googleCards([visit({ ...boxHill, eventId: "" })], [late]).length, 1);
  const otherCompany = event({ id: "plumb", iCalUID: "plumb@google.com", calendar: "emporo", summary: copy.summary, startMs });
  assert.equal(googleCards([visit({ ...boxHill, eventId: "" })], [otherCompany]).length, 1);

  const smith = visit({ id: "smith", address: "12 Smith Street", startMs, company: "emoro", eventId: "" });
  const beach = visit({ id: "beach", address: "4 Beach Road", startMs, company: "emoro", eventId: "" });
  const smithCopy = event({ id: "smith-g", iCalUID: "smith-g@google.com", summary: "12 Smith Street_Schedule Updated", startMs });
  const beachCopy = event({ id: "beach-g", iCalUID: "beach-g@google.com", summary: "4 Beach Road_Schedule Created", startMs });
  const supplier = event({ id: "supplier", iCalUID: "supplier@google.com", summary: "Supplier delivery", startMs });
  const shown = googleCards([smith, beach], [smithCopy, beachCopy, supplier]);
  assert.deepEqual(shown.map((card) => card.eventId), ["supplier"]);
  const rows = cardsFromRows([row({
    address: "Unit 3/936 Station St, Box Hill North",
    visit_event: "7md4iun298ontv2obv2vqrrr7k",
    visit_date: "2026-12-14",
    visit_time: "09:00",
    tenants: "Ada\t0412345678",
  })], false);
  assert.equal(rows.cards.length, 1);
  assert.match(rows.cards[0]?.jobHref ?? "", /\/jobs\/job\/job-1\?business=emoro/);
  assert.match(rows.cards[0]?.smsHref ?? "", /job=job-1/);
  assert.match(rows.cards[0]?.smsHref ?? "", /business=emoro/);
  assert.equal(googleCards(rows.visits, [copy]).length, 0);
});

test("the flag view keeps the test phone and hides a placeholder tenant", () => {
  const shown = cardsFromRows([row(), row({ job_id: "job-2", visit_id: "visit-2", tenants: "Alex\t0412345678" })], true);
  assert.equal(shown.visits.length, 2);
  assert.equal(shown.cards.length, 1);
  assert.equal(shown.cards[0]?.tenantPhone, "0430016655");
  const hidden = cardsFromRows([row({ tenants: "Vacant\t0400000000" })], true);
  assert.equal(hidden.cards.length, 0);
  const blank = cardsFromRows([row({ tenants: "Vacant\t0430016655" })], true);
  assert.equal(blank.cards[0]?.tenantName, "");
  assert.equal(blank.cards[0]?.tenantPhone, "");
});
