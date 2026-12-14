import assert from "node:assert/strict";
import test from "node:test";

import { deskSortEditedLabel, deskSortHint, deskSortScheduledLabel, deskSortStatusLabel } from "@/lib/job-action-hints";
import { deskRowsSorted, deskSortChoice, deskStatusSortOrder } from "@/lib/jobs-app/desk-list";

const today = "2026-12-14";

test("status sort follows New, Quoting, Contacting and keeps the order inside a status", () => {
  assert.deepEqual(deskStatusSortOrder.slice(0, 3), ["new", "quoting", "contacting"]);
  const rows = [
    { id: "quote-new", main: "quoting" },
    { id: "new-old", main: "new" },
    { id: "contact", main: "contacting" },
    { id: "new-new", main: "new" },
    { id: "work", main: "in_progress" },
    { id: "unknown", main: "" },
  ];
  assert.deepEqual(deskRowsSorted(rows, "status", today).map((row) => row.id), ["new-old", "new-new", "quote-new", "contact", "work", "unknown"]);
  assert.equal(deskSortChoice(null), "status");
  assert.equal(deskSortChoice("nope"), "status");
  assert.equal(deskSortStatusLabel, "按状态");
  assert.equal(deskSortHint.includes("同一状态"), true);
});

test("recently updated is newest first, and a missing edit stays last", () => {
  const rows = [
    { id: "older", main: "new", editedAt: "2026-12-12T05:15:40.922Z" },
    { id: "newer", main: "finished", editedAt: "2026-12-14T06:49:19.268Z" },
    { id: "blank", main: "quoting", editedAt: "" },
  ];
  assert.deepEqual(deskRowsSorted(rows, "edited", today).map((row) => row.id), ["newer", "older", "blank"]);
  assert.equal(deskSortChoice("edited"), "edited");
  assert.equal(deskSortEditedLabel, "最近更新");
});

test("scheduled puts the nearest upcoming first, then past, then a blank date", () => {
  const rows = [
    { id: "blank", main: "new", scheduled: "" },
    { id: "later", main: "quoting", scheduled: "2026-12-20" },
    { id: "yesterday", main: "finished", scheduled: "2026-12-13" },
    { id: "today", main: "in_progress", scheduled: "2026-12-14T06:00:00.000Z" },
    { id: "old", main: "complete", scheduled: "2026-12-01" },
    { id: "tomorrow", main: "contacting", scheduled: "2026-12-15" },
  ];
  assert.deepEqual(deskRowsSorted(rows, "scheduled", today).map((row) => row.id), ["today", "tomorrow", "later", "yesterday", "old", "blank"]);
  assert.equal(deskSortChoice("scheduled"), "scheduled");
  assert.equal(deskSortScheduledLabel, "预约时间");
});
