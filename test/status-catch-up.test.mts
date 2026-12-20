import assert from "node:assert/strict";
import test from "node:test";

import { skippedStepLabel } from "@/lib/intro-chip";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { backwardAsk, backwardKeepLabel, backwardRedoLabel } from "@/lib/job-action-hints";
import { catchUpSteps, statusMove, stepIsAfterStatus } from "@/lib/jobs-app/status-catch-up";
import { readFileSync } from "node:fs";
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

test("a backward move from In Progress to Quoting reopens later steps and keeps earlier checks", () => {
  assert.equal(stepIsAfterStatus("intro", "Quoting"), false);
  assert.equal(stepIsAfterStatus("sms", "Quoting"), false);
  assert.equal(stepIsAfterStatus("quote", "Quoting"), false);
  assert.equal(stepIsAfterStatus("book", "Quoting"), true);
  assert.equal(stepIsAfterStatus("depart", "Quoting"), true);
  assert.equal(stepIsAfterStatus("leave", "Quoting"), true);
  assert.equal(stepIsAfterStatus("completion", "Quoting"), true);
  const kept = jobNextView({
    status: "Quoting",
    introStatus: "sent",
    scheduled: "2026-12-14",
    statusStepMode: "kept",
    hasTenantPhone: true,
  }, jobStepLinks({ jobId: "job", business: "emoro", smsHref: "/sms", bookingAllowed: true }));
  assert.equal(kept.items.find((item) => item.id === "intro")?.kept, true);
  assert.equal(kept.items.find((item) => item.id === "book")?.state, "done");
  const redo = jobNextView({
    status: "Quoting",
    introStatus: "sent",
    scheduled: "2026-12-14",
    statusStepMode: "redo",
    hasTenantPhone: true,
  }, jobStepLinks({ jobId: "job", business: "emoro", smsHref: "/sms", bookingAllowed: true }));
  assert.equal(redo.items.find((item) => item.id === "intro")?.state, "done");
  assert.equal(redo.items.find((item) => item.id === "book")?.state === "done", false);
  assert.equal(redo.items.find((item) => item.id === "book")?.redo, true);
  const screen = readFileSync(new URL("../src/components/jobs/status-catch-up.tsx", import.meta.url), "utf8");
  assert.equal(screen.includes("backwardAsk"), true);
  assert.equal(backwardAsk, "相应的 steps 要重新做，还是只改状态？");
  assert.equal(backwardRedoLabel, "steps 也重做");
  assert.equal(backwardKeepLabel, "只改状态");
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.equal(route.includes("sends: false"), true);
  assert.equal(route.includes("calendar"), false);
  assert.equal(route.includes('action === "statusRedoSend"'), true);
  assert.equal(route.includes("resend: true"), true);
  assert.equal(route.includes("confirm !== true"), true);
  assert.equal(screen.includes("statusRedoSend"), true);
  assert.equal(screen.includes("skippedMessages"), true);
  assert.equal(screen.includes("/jobs/api/new/intro"), false);
  const migration = readFileSync(new URL("../db/migrations/052_status_step_mode.sql", import.meta.url), "utf8");
  assert.match(migration, /status_step_mode/);
  assert.equal(migration.includes("DROP TABLE"), false);
});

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
  assert.equal(skippedStepLabel("intro"), "已跳过介绍邮件");
  assert.equal(skippedStepLabel("sms"), "已跳过预约短信");
  assert.equal(skippedStepLabel("book"), "已跳过预约时间");
  assert.equal(skippedStepLabel("quote"), "已跳过报价");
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
