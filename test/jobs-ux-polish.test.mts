import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { notionMoney } from "@/lib/jobs-app/notion-money";
import { statusDetailShown, statusDisplayLabel } from "@/lib/jobs-app/status-display";
import { skippedStepLabel } from "@/lib/intro-chip";

test("stored Notion statuses get a readable label and a repeated pill is hidden", () => {
  assert.equal(statusDisplayLabel("Quote Pending Approve"), "Pending approval");
  assert.equal(statusDisplayLabel("Quote Rejected_Webhook"), "Quote rejected");
  assert.equal(statusDisplayLabel("Invoicing (final)"), "Invoicing, final");
  assert.equal(statusDetailShown("Quoting", "Quoting"), "");
  assert.equal(statusDetailShown("Invoicing", "Invoicing (final)"), "Invoicing, final");
});

test("invoice amounts are read from a number, a formula, or a rollup", () => {
  assert.equal(notionMoney({ number: 220 }), "220.00");
  assert.equal(notionMoney({ formula: { number: 110.5 } }), "110.50");
  assert.equal(notionMoney({ rollup: { array: [{ number: 88 }] } }), "88.00");
  assert.equal(notionMoney({ number: null }), "");
});

test("skipped step labels stay in one language", () => {
  assert.equal(skippedStepLabel("intro"), "已跳过介绍邮件");
  assert.match(skippedStepLabel("intro"), /^[\u4e00-\u9fff]+$/);
});

test("phone lists use cards, quotes wait to show a count, and library prices are listed", () => {
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const library = readFileSync(new URL("../src/components/jobs/library-desk.tsx", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  assert.match(desk, /PhoneBoard/);
  assert.match(desk, /TEST jobs/);
  assert.match(desk, /fence-ask/);
  assert.equal(desk.includes("Contact preview</Link>\n            <Link"), false);
  assert.match(docs, /min-\[1100px\]:hidden/);
  assert.equal(docs.includes("Open this page on a desktop screen."), false);
  assert.match(docs, /rows === null \? \[\]/);
  assert.match(docs, /Mark as paid/);
  assert.match(home, />Call</);
  assert.match(home, />Navigate</);
  assert.match(home, />Depart</);
  assert.match(home, />Photos</);
  assert.match(home, />Leave</);
  assert.equal(home.includes("sms:"), false);
  assert.match(library, /Price history/);
  assert.match(library, /PriceHistoryPanel/);
  assert.match(library, /Add snippet/);
  assert.match(calendar, /Hours −/);
  assert.match(calendar, /Reload/);
  assert.match(calendar, /scrollbar-width:none/);
  assert.match(calendar, /calendarHold/);
  assert.doesNotMatch(nav, /Contact preview/);
  assert.match(nav, /Notes library/);
});
