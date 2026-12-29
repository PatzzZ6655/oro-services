import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";

import { calendarJobContacts, cardsFromRows, type CalendarVisitRow } from "@/lib/jobs-app/calendar-feed";
import { calendarMenuActions, calendarMenuContactActions, calendarMenuJob } from "@/lib/jobs-app/calendar-menu";
import { completionTarget } from "@/lib/jobs-app/contact-situation";
import { jobCopyPrefill } from "@/lib/jobs-app/job-copy";
import { writeJobContactLink } from "@/lib/jobs-app/job-record";
import { mergeSmsChooser, smsChooserFromParams, smsPickToChooser } from "@/lib/sms-chooser";
import {
  automaticEmailContact,
  clipContactNote,
  contactCopiesToJobTenants,
  namedScheduleContact,
  sameAddressTemporarySuggestions,
  smsSendPhones,
  splitSmsContacts,
} from "@/lib/jobs-app/temporary-contact";
import type { Query } from "@/lib/jobs/queries";

function row(patch: Partial<CalendarVisitRow> = {}): CalendarVisitRow {
  return {
    job_id: "job-1",
    business: "emoro",
    status: "Scheduled",
    contact_state: "has_contact",
    address: "12 Test Street, Richmond VIC 3121",
    title: "Tap",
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

test("a temporary contact note is stored on the job link and can be edited", async () => {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.none(`CREATE TABLE platform.job_contacts (
    job_id text NOT NULL,
    contact_id text NOT NULL,
    role text NOT NULL,
    note text,
    PRIMARY KEY (job_id, contact_id)
  )`);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const query: Query = async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
  await writeJobContactLink(query, "job-1", "contact-1", "other", "  Tenant's friend \n 代开门  ");
  const saved = await query<{ role: string; note: string }>(`SELECT role, note FROM platform.job_contacts WHERE job_id = $1`, ["job-1"]);
  assert.equal(saved[0]?.role, "other");
  assert.equal(saved[0]?.note, "Tenant's friend 代开门");
  await writeJobContactLink(query, "job-1", "contact-1", "other", "代开门");
  const edited = await query<{ note: string }>(`SELECT note FROM platform.job_contacts WHERE contact_id = $1`, ["contact-1"]);
  assert.equal(edited[0]?.note, "代开门");
  assert.equal(contactCopiesToJobTenants("other"), false);
  assert.equal(contactCopiesToJobTenants("tenant"), true);
  assert.equal(clipContactNote("x".repeat(250)).length, 200);
  const migration = readFileSync(new URL("../db/migrations/053_job_contacts_note.sql", import.meta.url), "utf8");
  assert.match(migration, /ALTER TABLE platform\.job_contacts ADD COLUMN IF NOT EXISTS note text/);
});

test("same-address history suggests earlier temporary contacts and does not attach the current job", () => {
  const suggestions = sameAddressTemporarySuggestions({
    currentJobId: "job-now",
    propertyId: "",
    address: "12 Test Street, Richmond VIC 3121",
    alreadyPhones: ["0411000000"],
    rows: [
      { jobId: "job-now", propertyId: "", address: "12 Test Street, Richmond", name: "Already", phone: "0411222333", email: "", note: "here" },
      { jobId: "job-old", propertyId: "prop-1", address: "12 test street, richmond vic 3121", name: "Friend", phone: "0498765432", email: "friend@example.com", note: "Tenant's friend" },
      { jobId: "job-other", propertyId: "", address: "8 Pipe Road, Carlton", name: "Elsewhere", phone: "0422000000", email: "", note: "no" },
      { jobId: "job-dup", propertyId: "", address: "12 Test Street, Richmond", name: "Friend again", phone: "0498 765 432", email: "", note: "later" },
      { jobId: "job-taken", propertyId: "prop-9", address: "12 Test Street, Richmond", name: "On this job", phone: "0411000000", email: "", note: "skip" },
    ],
  });
  assert.deepEqual(suggestions, [{ name: "Friend", phone: "0498765432", email: "friend@example.com", note: "Tenant's friend" }]);
  const byProperty = sameAddressTemporarySuggestions({
    currentJobId: "job-now",
    propertyId: "prop-9",
    address: "somewhere else",
    rows: [{ jobId: "job-old", propertyId: "prop-9", address: "old wording", name: "Keys", phone: "0412345678", email: "", note: "代开门" }],
  });
  assert.equal(byProperty[0]?.note, "代开门");
});

test("copy job and automatic email never take a temporary contact", () => {
  const prefill = jobCopyPrefill({
    business: "emoro",
    address: "12 Test Street",
    customer: "Ray",
    pmEmail: "pm@example.com",
    vacant: false,
    contacts: [
      { role: "other", name: "Friend", phone: "0498765432", email: "friend@example.com" },
      { role: "tenant", name: "Ada", phone: "0412345678", email: "ada@example.com" },
    ],
  });
  assert.deepEqual(prefill.tenants, [{ name: "Ada", phone: "0412345678", email: "ada@example.com" }]);
  const onlyTemporary = [
    { role: "other", name: "Friend", phone: "0498765432", email: "friend@example.com" },
  ];
  assert.equal(namedScheduleContact(onlyTemporary), undefined);
  assert.equal(automaticEmailContact(onlyTemporary, "tenant"), undefined);
  assert.equal(automaticEmailContact(onlyTemporary, "owner"), undefined);
  assert.equal(completionTarget({ kind: "tenant", contacts: onlyTemporary }).email, "");
  assert.equal(completionTarget({ kind: "owner", contacts: onlyTemporary }).email, "");
  const owner = namedScheduleContact([
    ...onlyTemporary,
    { role: "owner", name: "Pat Owner", phone: "0411222333", email: "owner@example.com" },
  ]);
  assert.equal(owner?.email, "owner@example.com");
});

test("calendar long-press ranks a temporary contact first with one Call and one SMS each", () => {
  const source = readFileSync(new URL("../src/lib/jobs-app/calendar-feed.ts", import.meta.url), "utf8");
  assert.match(source, /jc\.role IN \('tenant', 'owner', 'other'\)/);
  assert.match(source, /jc\.note/);
  const contacts = calendarJobContacts(row({
    contacts: "Ada Chen\t0412345678\ttenant\nFriend Keys\t0498765432\tother\tTenant's friend",
  }));
  assert.deepEqual(contacts, [
    { name: "Friend Keys", phone: "0498765432", role: "other", note: "Tenant's friend" },
    { name: "Ada Chen", phone: "0412345678" },
  ]);
  const samePhone = calendarJobContacts(row({
    tenants: "Ada Chen\t0412345678",
    contacts: "Friend Keys\t0412345678\tother\t代开门",
  }));
  assert.equal(samePhone.length, 1);
  assert.equal(samePhone[0]?.role, "other");
  const cards = cardsFromRows([row({
    contacts: "Friend Keys\t0498765432\tother\t代开门",
  })], false).cards;
  assert.equal(cards[0]?.tenantName, "Ada Chen");
  assert.equal(cards[0]?.tenantPhone, "0412345678");
  assert.match(cards[0]?.smsHref ?? "", /temp=/);
  assert.match(cards[0]?.smsHref ?? "", /0498765432/);
  const menu = calendarMenuJob({
    jobHref: cards[0]?.jobHref,
    address: cards[0]?.address,
    contacts: cards[0]?.contacts,
    smsHref: cards[0]?.smsHref,
  });
  const contactActions = calendarMenuContactActions(menu!);
  const calls = contactActions.filter((item) => item.href.startsWith("tel:"));
  const sms = contactActions.filter((item) => item.id === "sms");
  assert.equal(calls.length, 2);
  assert.equal(sms.length, 1);
  assert.equal(calls[0]?.badge, "临时");
  assert.equal(calls[0]?.note, "代开门");
  assert.equal(calls[0]?.label, "Call Friend Keys · 0498 765 432");
  assert.equal(calls[1]?.badge, "");
  assert.equal(sms[0]?.label, "SMS");
  const combined = [...contactActions, ...calendarMenuActions(menu!)];
  assert.equal(combined.filter((item) => item.href.startsWith("tel:")).length, 2);
  assert.equal(combined.filter((item) => item.id === "sms" || item.href.startsWith("/sms?")).length, 1);
});

test("the SMS chooser keeps temporary contacts first and out of the tenant list", () => {
  const split = splitSmsContacts([
    { name: "Ada", phone: "0412345678", role: "tenant" },
    { name: "Friend", phone: "0498765432", role: "other", note: "代开门" },
    { name: "Owner", phone: "0411000000", role: "owner" },
  ]);
  assert.deepEqual(split.tenants, [{ name: "Ada", phone: "0412345678" }]);
  assert.deepEqual(split.temporaryContacts, [{ name: "Friend", phone: "0498765432", note: "代开门" }]);
  const fromLink = smsChooserFromParams(new URLSearchParams("job=abc&name=Ada&to=0412345678&temp=Friend%7C0498765432%7C%E4%BB%A3%E5%BC%80%E9%97%A8"));
  const merged = mergeSmsChooser(fromLink, smsPickToChooser({
    id: "abc",
    status: "Scheduled",
    vacant: false,
    tenantName: "Ada",
    pmName: "",
    brand: "Emoro",
    address: "12 Test Street",
    tenantPhone: "0412345678",
    pmPhone: "",
    tenants: [{ name: "Ada", phone: "0412345678" }],
    temporaryContacts: [{ name: "Friend", phone: "0498765432", note: "代开门" }],
  }), {});
  assert.deepEqual(merged.tenants, [{ name: "Ada", phone: "0412345678" }]);
  assert.equal(merged.temporaryContacts?.[0]?.note, "代开门");
  assert.equal(merged.tenants?.some((person) => person.phone === "0498765432"), false);
  const send = smsSendPhones({
    audience: "tenant",
    pick: "temp:0498765432",
    temporary: split.temporaryContacts,
    tenants: split.tenants,
    pmPhone: "",
  });
  assert.deepEqual(send.phones, ["0498765432"]);
  assert.equal(send.temporary, true);
  const tenants = smsSendPhones({ ...send, audience: "tenant", pick: "tenants", temporary: split.temporaryContacts, tenants: split.tenants, pmPhone: "" });
  assert.deepEqual(tenants.phones, ["0412345678"]);
  assert.equal(tenants.temporary, false);
  const screen = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-people-contacts.tsx", import.meta.url), "utf8");
  const chooser = readFileSync(new URL("../src/components/sms/status-sms-chooser.tsx", import.meta.url), "utf8");
  const texts = readFileSync(new URL("../src/components/jobs/group-sms-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /Temporary contact/);
  assert.match(screen, /Reuse from same address/);
  assert.equal(screen.includes('title: "Other"'), false);
  assert.match(desk, /Temporary contact/);
  assert.match(desk, /Note \/ relation/);
  assert.match(chooser, /Temporary contact/);
  assert.match(texts, /title: "Temporary contact"/);
});
