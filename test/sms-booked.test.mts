import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookedTenantSms, defaultTenantSmsMode, sharedSms } from "@/lib/jobs-app/sms";
import { fillSmsTemplate, smsTemplates } from "@/lib/sms-templates";

const names = ["Yi Zhang", "Jason Delderfield", "Amanda Delderfield", "Yue Yuan"];
const address = "Unit 2/16 Simpsons Rd, Box Hill";
const brand = "Emoro Building";
const agency = "The Barry Plant Eastern Group";
const scheduled = "2026-12-01T09:00:00+11:00";

test("a scheduled date selects the booked text and a blank date stays on contact", () => {
  assert.equal(defaultTenantSmsMode(""), "contact");
  assert.equal(defaultTenantSmsMode("   "), "contact");
  assert.equal(defaultTenantSmsMode(scheduled), "booked");
  assert.equal(defaultTenantSmsMode("2026-12-01"), "booked");
});

test("the booked tenant text confirms the slot and leaves the contact wording alone", () => {
  const template = smsTemplates.find((item) => item.id === "first-visit")?.english ?? "";
  assert.equal(
    template,
    "Hi [Name], Pat from [Brand] here. We've got a work order from [Agency] for [Address]. When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!",
  );
  const filled = fillSmsTemplate(template, {
    name: "",
    pmName: "",
    brand,
    agency,
    address,
    day: "",
    time: "",
    mins: "",
    reason: "",
    issue: "",
  });
  const contacts = names.map((name, index) => ({ name, phone: `+6143001665${index}`, sms: "" }));
  const contact = sharedSms(filled, contacts, contacts.map((row) => row.phone));
  assert.equal(
    contact,
    [`Hi all,`, ``, `Pat from Emoro Building here. We've got a work order from The Barry Plant Eastern Group for ${address}. When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!`].join("\n"),
  );
  const booked = bookedTenantSms({ names, recipientCount: names.length, brand, address, scheduled });
  assert.equal(
    booked,
    [`Hi all,`, ``, `Pat from Emoro Building here. Just confirming we're booked in for Tuesday 1 December, around 9am for the repair at ${address}. Please make sure we can access the work area at that time. If you need to change it, just let me know as early as you can. Thanks!`].join("\n"),
  );
  assert.equal(booked.includes("When suits you"), false);
  assert.equal(booked.includes("If anything changes"), false);
  assert.equal(booked.includes("24 hours"), false);
  assert.equal(booked.includes("See you then"), false);
  assert.equal(
    bookedTenantSms({ names, recipientCount: names.length, brand, address, scheduled: "2026-12-01" }).includes("Tuesday 1 December, [time]"),
    true,
  );
  assert.equal(
    bookedTenantSms({ names, recipientCount: names.length, brand, address, scheduled: "" }).includes("[date] [time]"),
    true,
  );
  const screen = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../src/components/jobs/schedule-screen.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("../src/components/jobs/sms-picker.tsx", import.meta.url), "utf8");
  assert.match(screen, /landOnSchedule/);
  assert.match(schedule, /smsHref/);
  assert.match(picker, /Already booked/);
  assert.match(picker, /Contact/);
  assert.equal(picker.includes("sms:"), true);
  assert.equal(readFileSync(new URL("../src/components/jobs/depart-screen.tsx", import.meta.url), "utf8").includes("booking="), false);
});
