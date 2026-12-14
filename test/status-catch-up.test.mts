import assert from "node:assert/strict";
import test from "node:test";

import { skippedStepLabel } from "@/lib/intro-chip";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { catchUpSteps, statusMove } from "@/lib/jobs-app/status-catch-up";
import { planStepSkip } from "@/lib/jobs-app/step-skip";

const base = {
  quoteFirst: false,
  vacant: false,
  hasTenantPhone: true,
  introRecorded: false,
  smsRecorded: false,
  bookRecorded: false,
  quoteRecorded: false,
};

test("a forward jump lists the missing steps, and a backward jump saves directly", () => {
  assert.equal(statusMove("New Work Order", "Contacting Tenant 1"), "forward");
  assert.equal(statusMove("In Progress", "Quoting"), "back");
  assert.equal(statusMove("Contacting Tenant 1", "Contacting Tenant 2"), "side");
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "Contacting Tenant 0" }).map((step) => step.id), []);
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "Contacting Tenant 1" }).map((step) => step.label), ["Intro email", "First booking text"]);
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "Quoting" }).map((step) => step.id), ["intro", "sms"]);
  assert.deepEqual(catchUpSteps({ ...base, from: "Draft", to: "Quoting" }).map((step) => step.id), ["intro", "sms"]);
  assert.equal(planStepSkip({ step: "intro", status: "Draft", quoteFirst: true, now: "2026-12-14T06:49:00.000Z" }).notion?.Status, undefined);
  assert.equal(planStepSkip({ step: "sms", status: "Draft", quoteFirst: true, now: "2026-12-14T06:49:00.000Z" }).notion, null);
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "In Progress", quoteFirst: true }).map((step) => step.id), ["intro", "sms", "quote", "book"]);
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "In Progress", introRecorded: true, smsRecorded: true }).map((step) => step.id), ["book"]);
  assert.deepEqual(catchUpSteps({ ...base, from: "In Progress", to: "Quoting" }), []);
  assert.deepEqual(catchUpSteps({ ...base, from: "New Work Order", to: "In Progress", vacant: true, quoteFirst: true }).map((step) => step.id), ["quote", "book"]);
});

test("a skipped step keeps its label and a skipped booking is not a visit", () => {
  assert.equal(skippedStepLabel("intro"), "跳过 Intro email");
  assert.equal(skippedStepLabel("sms"), "跳过 First booking text");
  assert.equal(skippedStepLabel("book"), "跳过 Book a time");
  assert.equal(skippedStepLabel("quote"), "跳过 Quote");
  const plan = planStepSkip({ step: "book", status: "New Work Order", quoteFirst: false, now: "2026-12-13T01:00:00.000Z" });
  assert.equal(plan.sends, false);
  assert.equal(plan.notion, null);
  const links = jobStepLinks({ jobId: "job", business: "emoro", smsHref: "/sms", bookingAllowed: true });
  const card = jobNextView({
    status: "In Progress",
    introStatus: "skipped",
    introSkippedAt: "2026-12-13T01:00:00.000Z",
    smsSkippedAt: "2026-12-13T01:00:00.000Z",
    bookSkippedAt: "2026-12-13T01:00:00.000Z",
    quoteSkippedAt: "2026-12-13T01:00:00.000Z",
    quoteFirst: true,
    hasTenantPhone: true,
    bookingAllowed: true,
  }, links);
  assert.equal(card.items.find((item) => item.id === "intro")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "sms")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "book")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "quote")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "book")?.when, "");
  assert.equal(card.items.find((item) => item.id === "depart")?.state, "next");
  assert.equal(card.items.find((item) => item.id === "leave")?.state, "later");
});
