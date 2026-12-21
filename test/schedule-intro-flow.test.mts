import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { introLandingNotice, noEmailIntroNotice } from "@/lib/jobs-app/intro-email";
import { jobNextView, jobStepLinks, schedulePageNextView } from "@/lib/jobs-app/next-step";
import { situationPlan } from "@/lib/jobs-app/situation";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const tenantSms = scheduleSmsHref({
  status: "New Work Order",
  vacant: false,
  tenantName: "Nicolene Labuschagne",
  tenantEmail: "nicolene@example.com",
  tenantPhone: "0430016655",
  pmName: "Pat",
  pmPhone: "0430016655",
  brand: "Emoro Building",
  address: "Unit 304/434-436 Burke Rd, Camberwell",
  jobId,
  business: "emoro",
});
const ownerSms = scheduleSmsHref({
  status: "New Work Order",
  vacant: false,
  tenantName: "Owner",
  tenantEmail: "",
  tenantPhone: "0430016655",
  pmName: "Pat",
  pmPhone: "",
  brand: "Emoro Building",
  address: "1 Owner St",
  jobId,
  business: "emoro",
});
const keySms = scheduleSmsHref({
  status: "Job Key Appointing",
  vacant: true,
  tenantName: "Vacant",
  tenantEmail: "",
  tenantPhone: "",
  pmName: "Pat",
  pmPhone: "0430016655",
  brand: "Emoro Building",
  address: "2 Key St",
  jobId,
  business: "emoro",
});

test("tenant jobs go intro then one Schedule SMS and booking track", () => {
  const plan = situationPlan("tenant", false, true);
  assert.equal(plan.next, "intro");
  assert.equal(plan.skipIntro, false);
  const links = jobStepLinks({ jobId, business: "emoro", smsHref: tenantSms, bookingAllowed: true });
  const afterIntro = schedulePageNextView(jobNextView({
    status: "New Work Order",
    introStatus: "sent",
    introAt: "2026-12-10T01:00:00.000Z",
    hasTenantPhone: true,
    hasTenantEmail: true,
    bookingAllowed: true,
  }, links));
  assert.equal(afterIntro.action, null);
  assert.deepEqual(afterIntro.items.map((item) => [item.id, item.state]), [
    ["intro", "done"],
    ["sms", "next"],
    ["book", "later"],
  ]);
  assert.equal(afterIntro.items.find((item) => item.id === "sms")?.href, tenantSms);
  const afterText = schedulePageNextView(jobNextView({
    status: "Contacting Tenant 1",
    introStatus: "sent",
    smsOpenedAt: "2026-12-10T01:20:00.000Z",
    hasTenantPhone: true,
    hasTenantEmail: true,
    bookingAllowed: true,
  }, links));
  assert.equal(afterText.items.find((item) => item.id === "sms")?.state, "done");
  assert.equal(afterText.items.find((item) => item.id === "book")?.state, "next");
  assert.equal(afterText.action, null);
  assert.equal(introLandingNotice("sent", "Sent."), "Intro email sent.");
});

test("owner direct with only a phone skips intro and opens Schedule SMS", () => {
  const plan = situationPlan("landlord", false, false);
  assert.equal(plan.contactParty, "landlord");
  assert.equal(plan.skipIntro, true);
  assert.equal(plan.next, "schedule");
  const links = jobStepLinks({ jobId, business: "emoro", smsHref: ownerSms, bookingAllowed: true });
  const view = schedulePageNextView(jobNextView({
    status: "New Work Order",
    introStatus: "skipped",
    introSkippedAt: "2026-12-10T01:00:00.000Z",
    hasTenantPhone: true,
    hasTenantEmail: false,
    bookingAllowed: true,
  }, links));
  assert.equal(view.items.some((item) => item.id === "intro"), false);
  assert.equal(view.items.find((item) => item.id === "sms")?.state, "next");
  assert.equal(view.items.find((item) => item.id === "sms")?.label, "First booking text");
  assert.equal(view.action, null);
  assert.equal(noEmailIntroNotice, "No email address. Intro email skipped.");
});

test("vacant key jobs skip tenant intro and text the property manager", () => {
  const plan = situationPlan("vacant", false, true);
  assert.equal(plan.skipIntro, true);
  assert.equal(plan.next, "schedule");
  assert.match(keySms, /vacant=1/);
  assert.match(keySms, /pmto=0430016655/);
  const links = jobStepLinks({ jobId, business: "emoro", smsHref: keySms, bookingAllowed: true });
  const view = schedulePageNextView(jobNextView({
    status: "Job Key Appointing",
    vacant: true,
    hasTenantPhone: true,
    hasTenantEmail: false,
    bookingAllowed: true,
  }, links));
  assert.equal(view.items.some((item) => item.id === "intro"), false);
  assert.equal(view.items.find((item) => item.id === "sms")?.label, "Text PM for keys");
  assert.equal(view.items.find((item) => item.id === "sms")?.state, "next");
  assert.equal(view.items.some((item) => item.id === "keys"), true);
  assert.equal(view.items.some((item) => item.label === "First booking text"), false);
});

test("neighbour jobs keep tenant contact and a neighbour booking step", () => {
  const links = jobStepLinks({ jobId, business: "emoro", smsHref: tenantSms, bookingAllowed: true });
  const view = schedulePageNextView(jobNextView({
    status: "New Work Order",
    introStatus: "sent",
    hasTenantPhone: true,
    hasTenantEmail: true,
    neighbourInvolved: true,
    bookingAllowed: true,
  }, links));
  assert.equal(view.items.find((item) => item.id === "sms")?.state, "next");
  assert.equal(view.items.find((item) => item.id === "neighbour")?.href, "#job-booking");
  assert.notEqual(view.action?.id, "neighbour");
  const panel = readFileSync(new URL("../src/components/jobs/booking-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /neighbourInvolved \? "neighbour"/);
  assert.match(panel, /vacant \? "none"/);
});

test("Schedule is the single home for booking SMS, Message sent, and booking", () => {
  const created = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  const retry = readFileSync(new URL("../src/components/jobs/intro-retry-screen.tsx", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../src/components/jobs/schedule-screen.tsx", import.meta.url), "utf8");
  const card = readFileSync(new URL("../src/components/jobs/next-step-card.tsx", import.meta.url), "utf8");
  const sent = readFileSync(new URL("../src/components/sms/message-sent-button.tsx", import.meta.url), "utf8");
  const neon = readFileSync(new URL("../src/lib/platform/cutover/neon-jobs.ts", import.meta.url), "utf8");
  assert.match(created, /landOnSchedule/);
  assert.equal(created.includes("introPhase === \"sms\""), false);
  assert.match(retry, /\/jobs\/schedule\?job=/);
  assert.equal(schedule.includes("💬 短信"), false);
  assert.match(schedule, /<NextStepCard\n          schedule/);
  assert.match(card, /MessageSentButton/);
  assert.match(card, /smsNext && jobId && business/);
  assert.match(card, /flowPillDone/);
  assert.match(card, /flowPillNext/);
  assert.match(sent, /firstBookingSent/);
  assert.equal(sent.includes("sms:"), false);
  assert.match(neon, /first_booking_sms_at/);
  assert.match(neon, /Last Contact Attempt At/);
});
