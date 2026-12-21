import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calendarJobContacts, cardsFromRows, type CalendarVisitRow } from "@/lib/jobs-app/calendar-feed";
import { calendarMenuContactActions, calendarMenuJob } from "@/lib/jobs-app/calendar-menu";

function row(patch: Partial<CalendarVisitRow> = {}): CalendarVisitRow {
  return {
    job_id: "job-1",
    business: "emoro",
    status: "Scheduled",
    contact_state: "has_contact",
    address: "Unit 304/434-436 Burke Rd, Camberwell",
    title: "Camberwell",
    tenants: "Ada Chen\t0412345678",
    schedule_name: "",
    schedule_phone: "",
    job_event: "",
    scheduled_end: "",
    visit_id: "visit-1",
    visit_date: "2026-12-21",
    visit_time: "09:00",
    visit_event: "",
    position: "1",
    ...patch,
  };
}

test("calendar visit rows load tenant, owner, and customer phones", () => {
  const source = readFileSync(new URL("../src/lib/jobs-app/calendar-feed.ts", import.meta.url), "utf8");
  assert.match(source, /customer_phone/);
  assert.match(source, /platform\.job_contacts/);
  assert.match(source, /contact_party/);
  const route = readFileSync(new URL("../src/app/jobs/api/calendar/route.ts", import.meta.url), "utf8");
  assert.match(route, /loadVisitRows/);
  assert.match(route, /loadContactMutesForJobs/);
  assert.match(route, /cardsFromRows/);
  assert.equal(source.includes("mute-store"), false);
});

test("calendar cards keep a tenant name and phone for the long-press menu", () => {
  const cards = cardsFromRows([row()], false).cards;
  assert.equal(cards[0]?.tenantName, "Ada Chen");
  assert.equal(cards[0]?.tenantPhone, "0412345678");
  assert.deepEqual(cards[0]?.contacts, [{ name: "Ada Chen", phone: "0412345678" }]);
  const menu = calendarMenuJob({
    jobHref: cards[0]?.jobHref,
    address: cards[0]?.address,
    title: cards[0]?.title,
    contacts: cards[0]?.contacts,
    smsHref: cards[0]?.smsHref,
  });
  assert.equal(calendarMenuContactActions(menu!)[0]?.label, "Call Ada Chen · 0412 345 678");
});

test("multiple tenants keep every real phone number", () => {
  const contacts = calendarJobContacts(row({
    tenants: "Ada Chen\t0412345678\nLee Ng\t0498765432",
  }));
  assert.deepEqual(contacts, [
    { name: "Ada Chen", phone: "0412345678" },
    { name: "Lee Ng", phone: "0498765432" },
  ]);
});

test("owner direct and missing tenants fall back to the owner or customer phone", () => {
  const owner = calendarJobContacts(row({
    tenants: "",
    contact_party: "landlord",
    contacts: "Pat Owner\t0411222333\towner",
    customer_name: "Ray White",
    customer_phone: "0398765400",
  }));
  assert.deepEqual(owner, [{ name: "Pat Owner", phone: "0411222333" }]);
  const customer = calendarJobContacts(row({
    tenants: "",
    contact_party: "landlord",
    customer_name: "Jordan Owner",
    customer_phone: "0423456789",
  }));
  assert.deepEqual(customer, [{ name: "Jordan Owner", phone: "0423456789" }]);
  const noTenant = cardsFromRows([row({
    tenants: "",
    customer_name: "Alex Customer",
    customer_phone: "0434567890",
  })], false).cards[0];
  assert.equal(noTenant?.tenantName, "Alex Customer");
  assert.equal(noTenant?.tenantPhone, "0434567890");
});

test("a vacant job uses the PM phone and skips a placeholder tenant", () => {
  const vacant = cardsFromRows([row({
    contact_state: "vacant_key_pickup",
    contact_party: "vacant",
    tenants: "Vacant\t0400 000 000",
    customer_name: "Mia PM",
    customer_phone: "0411987654",
    status: "Job Key Appointing",
  })], false).cards[0];
  assert.equal(vacant?.tenantName, "Mia PM");
  assert.equal(vacant?.tenantPhone, "0411987654");
  assert.match(vacant?.smsHref ?? "", /vacant=1/);
  assert.match(vacant?.smsHref ?? "", /pmto=0411987654/);
});

test("placeholder and muted phones are left off the calendar contact", () => {
  const placeholder = calendarJobContacts(row({
    tenants: "Unknown*\t0400 000 000",
    customer_name: "Office",
    customer_phone: "0400 000 000",
  }));
  assert.deepEqual(placeholder, []);
  const muted = calendarJobContacts(row({
    tenants: "Ada Chen\t0412345678\nLee Ng\t0498765432",
    muted_phones: "+61412345678",
  }));
  assert.deepEqual(muted, [{ name: "Lee Ng", phone: "0498765432" }]);
  const mutedOnly = cardsFromRows([row({
    tenants: "Ada Chen\t0412345678",
    muted_phones: "0412345678",
    customer_name: "Mia PM",
    customer_phone: "0411987654",
  })], false).cards[0];
  assert.equal(mutedOnly?.tenantPhone, "0411987654");
  assert.equal(mutedOnly?.contacts.some((contact) => contact.phone === "0412345678"), false);
});
