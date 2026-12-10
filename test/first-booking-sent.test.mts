import assert from "node:assert/strict";
import test from "node:test";
import { firstBookingAtField, firstBookingNotionProperties, firstBookingNotionStatus, firstBookingQuoteStatus } from "@/lib/jobs-app/first-booking-sent";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";

const jobId = "43291037f9ca812aa160c198413b3d74";
const links = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms/choose?job=" + jobId, bookingAllowed: false });

test("the first booking text uses Contacting Tenant 0 and Last Contact Attempt At", () => {
  const plan = firstBookingNotionProperties({
    currentStatus: "New Work Order",
    existingAt: "",
    now: "2026-12-10T01:20:00.000Z",
  });
  assert.equal(plan.status, firstBookingNotionStatus);
  assert.equal(plan.status, "Contacting Tenant 0");
  assert.deepEqual(plan.properties.Status, { select: { name: "Contacting Tenant 0" } });
  assert.deepEqual(plan.properties[firstBookingAtField], { date: { start: "2026-12-10T01:20:00.000Z" } });
  assert.equal(firstBookingAtField, "Last Contact Attempt At");
  const quoting = firstBookingNotionProperties({ currentStatus: "Quoting", existingAt: "", now: "2026-12-10T01:20:00.000Z" });
  assert.equal(quoting.status, firstBookingQuoteStatus);
  const later = firstBookingNotionProperties({ currentStatus: "Contacting Tenant 1", existingAt: "2026-12-10T01:20:00.000Z", now: "2026-12-10T03:00:00.000Z" });
  assert.equal(later.status, "Contacting Tenant 1");
  assert.deepEqual(later.properties, {});
  assert.equal(later.at, "2026-12-10T01:20:00.000Z");
});

test("after the text, a real job offers Notion booking and a quote-first job offers Quote", () => {
  const booked = jobNextView({
    status: "Contacting Tenant 0",
    introStatus: "sent",
    introAt: "2026-12-10T01:15:00.000Z",
    smsOpenedAt: "2026-12-10T01:20:00.000Z",
    hasTenantPhone: true,
    bookingAllowed: false,
  }, links);
  assert.equal(booked.items.find((item) => item.id === "sms")?.state, "done");
  assert.equal(booked.items.find((item) => item.id === "sms")?.when, "2026-12-10T01:20:00.000Z");
  assert.equal(booked.action?.label, "Book the time in Notion");
  const quote = jobNextView({
    status: "Contacting Tenant 0",
    introStatus: "sent",
    smsOpenedAt: "2026-12-10T01:20:00.000Z",
    quoteFirst: true,
    hasTenantPhone: true,
    bookingAllowed: false,
  }, links);
  assert.equal(quote.action?.label, "Quote");
  assert.match(quote.action?.href ?? "", /\/quote\?business=emoro$/);
});
