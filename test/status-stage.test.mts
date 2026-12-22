import assert from "node:assert/strict";
import test from "node:test";
import { chaseNextStatus } from "@/lib/job-status/chase";
import { statusPickerLists } from "@/lib/job-status/common-status";
import { notionStatusOptions } from "@/lib/job-status/map";
import { stageLine, stageOf } from "@/lib/job-status/stage";
import { planStepSkip } from "@/lib/jobs-app/step-skip";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const links = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms", bookingAllowed: true });

test("stageOf groups the existing labels and does not invent options", () => {
  assert.deepEqual(stageOf(""), { main: "new", sub: "" });
  assert.deepEqual(stageOf("New Work Order"), { main: "new", sub: "" });
  assert.deepEqual(stageOf("Draft"), { main: "new", sub: "Draft" });
  assert.deepEqual(stageOf("Quoting (Scheduled)"), { main: "quote", sub: "Scheduled" });
  assert.deepEqual(stageOf("Variation 1"), { main: "quote", sub: "1" });
  assert.deepEqual(stageOf("Contacting Tenant 2"), { main: "booking", sub: "2" });
  assert.deepEqual(stageOf("In Progress (Waiting)"), { main: "work", sub: "Waiting" });
  assert.deepEqual(stageOf("Invoicing (final)"), { main: "invoicing", sub: "final" });
  assert.deepEqual(stageOf("Aftercare (Scheduled)"), { main: "aftercare", sub: "Scheduled" });
  assert.deepEqual(stageOf("Complete"), { main: "closed", sub: "" });
  assert.deepEqual(stageOf("Combined"), { main: "closed", sub: "" });
  assert.equal(stageLine("In Progress (Waiting)"), "Work · Waiting");
  assert.equal(stageLine("Quoting (Contacting Tenant)", { chaseStep: 2 }), "Quote · Contacting tenant 2/3");
  assert.equal(stageLine("Quoting (Contacting Tenant)", { language: "zh", chaseStep: 2 }), "报价 · 联系租客 2/3");
  assert.equal(stageLine("New Work Order", { language: "zh" }), "新单");
});

test("a direct chase moves 1 then 2 then 3, and a quote chase keeps its label", () => {
  assert.equal(chaseNextStatus(1, "Contacting Tenant 1"), "Contacting Tenant 1");
  assert.equal(chaseNextStatus(2, "Contacting Tenant 1"), "Contacting Tenant 2");
  assert.equal(chaseNextStatus(3, "Contacting Tenant 2"), "Contacting Tenant 3 Cc PM");
  assert.equal(chaseNextStatus(1, "Quoting (Contacting Tenant)"), "Quoting (Contacting Tenant)");
  assert.equal(chaseNextStatus(2, "Quoting (Contacting Tenant)"), "Quoting (Contacting Tenant)");
  assert.equal(chaseNextStatus(3, "Quoting (Contacting Tenant)"), "Quoting (Contacting Tenant)");
  assert.equal(chaseNextStatus(1, "In Progress (Contacting Tenant)"), "In Progress (Contacting Tenant)");
});

test("skip records the step and does not send", () => {
  const now = "2026-12-12T01:00:00.000Z";
  const intro = planStepSkip({ step: "intro", status: "New Work Order", quoteFirst: false, now });
  assert.equal(intro.sends, false);
  assert.equal((intro.notion?.["Intro Email status"] as { select: { name: string } }).select.name, "skipped");
  const text = planStepSkip({ step: "sms", status: "New Work Order", quoteFirst: false, now });
  assert.equal(text.notion, null);
  assert.equal(text.status, "New Work Order");
  const direct = planStepSkip({ step: "book", status: "Contacting Tenant 1", quoteFirst: false, now });
  assert.equal(direct.notion, null);
  assert.equal(direct.status, "Contacting Tenant 1");
  const quote = planStepSkip({ step: "book", status: "New Work Order", quoteFirst: true, now });
  assert.equal(quote.notion, null);
  assert.equal(quote.status, "New Work Order");
  assert.equal(quote.sends, false);
  const card = jobNextView({
    status: "New Work Order",
    introSkippedAt: now,
    smsSkippedAt: now,
    bookSkippedAt: now,
    hasTenantPhone: true,
    bookingAllowed: true,
  }, links);
  assert.equal(card.items.find((item) => item.id === "intro")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "sms")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "book")?.state, "skipped");
  assert.equal(card.items.find((item) => item.id === "book")?.when, "");
  assert.equal(card.items.some((item) => item.id === "depart"), false);
  assert.notEqual(card.action?.label, "Depart");
  const quoted = jobNextView({
    status: "Quoting",
    quoteFirst: true,
    introStatus: "sent",
    smsOpenedAt: now,
    bookSkippedAt: now,
    hasTenantPhone: true,
    bookingAllowed: true,
  }, links);
  assert.equal(quoted.action?.label, "Quote");
});

test("the status picker keeps every option, with the common ones first", () => {
  for (const business of ["emoro", "emporo"] as const) {
    const lists = statusPickerLists(business);
    const all = notionStatusOptions[business];
    assert.deepEqual([...lists.common, ...lists.more].sort(), [...all].sort());
    assert.equal(lists.common.includes("Quoting"), true);
    assert.equal(lists.common.includes("Contacting Tenant 0"), true);
    assert.equal(lists.more.includes("Draft"), true);
    assert.equal(lists.common.some((label) => lists.more.includes(label)), false);
  }
});
