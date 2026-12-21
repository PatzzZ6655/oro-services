import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { messageSentLabel } from "@/lib/sms-message-sent";
import { firstBookingAtField, firstBookingNotionProperties, firstBookingNotionStatus, firstBookingQuoteStatus } from "@/lib/jobs-app/first-booking-sent";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";

const jobId = "43291037f9ca812aa160c198413b3d74";
const links = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms/choose?job=" + jobId, bookingAllowed: false });

test("the first booking text uses Contacting Tenant 1 and Last Contact Attempt At", () => {
  const plan = firstBookingNotionProperties({
    currentStatus: "New Work Order",
    existingAt: "",
    now: "2026-12-10T01:20:00.000Z",
  });
  assert.equal(plan.status, firstBookingNotionStatus);
  assert.equal(plan.status, "Contacting Tenant 1");
  assert.deepEqual(plan.properties.Status, { select: { name: "Contacting Tenant 1" } });
  assert.deepEqual(plan.properties[firstBookingAtField], { date: { start: "2026-12-10T01:20:00.000Z" } });
  assert.equal(firstBookingAtField, "Last Contact Attempt At");
  const quoting = firstBookingNotionProperties({ currentStatus: "Quoting", existingAt: "", now: "2026-12-10T01:20:00.000Z" });
  assert.equal(quoting.status, firstBookingQuoteStatus);
  const quoteFirst = firstBookingNotionProperties({ currentStatus: "New Work Order", existingAt: "", now: "2026-12-10T01:20:00.000Z", quoteFirst: true });
  assert.equal(quoteFirst.status, "Quoting (Contacting Tenant)");
  const later = firstBookingNotionProperties({ currentStatus: "Contacting Tenant 1", existingAt: "2026-12-10T01:20:00.000Z", now: "2026-12-10T03:00:00.000Z" });
  assert.equal(later.status, "Contacting Tenant 1");
  assert.deepEqual(later.properties, {});
  assert.equal(later.at, "2026-12-10T01:20:00.000Z");
  const again = firstBookingNotionProperties({ currentStatus: "New Work Order", existingAt: "2026-12-10T01:20:00.000Z", now: "2026-12-10T05:00:00.000Z" });
  assert.equal(again.at, "2026-12-10T01:20:00.000Z");
  assert.equal(again.properties[firstBookingAtField], undefined);
  assert.deepEqual(again.properties.Status, { select: { name: "Contacting Tenant 1" } });
  const held = firstBookingNotionProperties({ currentStatus: "Contacting Tenant 0", existingAt: "2026-12-10T01:20:00.000Z", now: "2026-12-10T05:00:00.000Z" });
  assert.deepEqual(held.properties, {});
  assert.equal(held.at, "2026-12-10T01:20:00.000Z");
});

test("Open Messages does not record the first booking text", () => {
  const chooser = readFileSync(new URL("../src/components/sms/status-sms-chooser.tsx", import.meta.url), "utf8");
  const texts = readFileSync(new URL("../src/components/jobs/group-sms-screen.tsx", import.meta.url), "utf8");
  assert.equal(chooser.includes("firstBookingSent"), false);
  assert.equal(texts.includes("firstBookingSent"), false);
  const openAt = chooser.indexOf("Open Messages");
  const anchor = chooser.slice(chooser.lastIndexOf("<a", openAt), openAt);
  assert.equal(anchor.includes("firstBookingSent"), false);
  assert.equal(anchor.includes("/api/platform/chase"), false);
  assert.match(chooser, /step !== 2/);
  assert.equal(messageSentLabel("zh"), "✓ 消息已发");
  assert.equal(messageSentLabel("en"), "✓ Message sent");
  assert.match(texts, /MessageSentButton/);
});

test("after the text, a real job offers the Jobs schedule page and a quote-first job offers Quote", () => {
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
  assert.equal(booked.action?.label, "Book a time");
  assert.equal(booked.action?.href, `/jobs/schedule?job=${jobId}&business=emoro`);
  assert.equal(booked.items.find((item) => item.id === "book")?.href.includes("notion.so"), false);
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
