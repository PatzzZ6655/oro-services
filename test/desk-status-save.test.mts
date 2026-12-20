import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { deskMainOf, deskRowsWithStatus, joinDeskRows } from "@/lib/jobs-app/desk-list";
import { mainStatusLabels } from "@/lib/job-status/map";

const loraine = "43291037-f9ca-808c-a7fb-c3e3895ba6e7";

test("saving Quoting replaces Draft on that desk row and leaves the other row", () => {
  const rows = joinDeskRows(
    [
      { jobId: loraine, business: "emoro", address: "10 Loraine Av, Box Hill North", title: "Jane_10 Loraine Av, BOX HILL NORTH_Gas Stove", status: "Draft" },
      { jobId: "other-job", business: "emoro", address: "1 Other St", title: "Other", status: "Draft" },
    ],
    [],
    [],
  );
  assert.equal(rows[0]?.main, "new");
  assert.equal(mainStatusLabels[rows[0]?.main || "new"], "新工单 New");
  assert.equal(rows[0]?.status, "Draft");
  const next = deskRowsWithStatus(rows, loraine.replace(/-/g, ""), "Quoting");
  assert.equal(next[0]?.status, "Quoting");
  assert.equal(next[0]?.main, "quoting");
  assert.equal(deskMainOf("Quoting"), "quoting");
  assert.equal(mainStatusLabels.quoting, "报价 Quoting");
  assert.equal(next[1]?.status, "Draft");
  assert.equal(next[1]?.main, "new");
  assert.equal(rows[0]?.status, "Draft");
});

test("a status save writes Notion, then the list applies the status that was written", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  const apply = route.slice(route.indexOf('action === "statusCatchUp"'), route.indexOf('if (action === "status")'));
  const skip = apply.indexOf("recordStepSkip");
  const patch = apply.lastIndexOf("patchJob(jobId, { Status:");
  const saved = apply.lastIndexOf("status: next");
  assert.equal(skip > 0 && patch > skip && saved > patch, true);
  const screen = readFileSync(new URL("../src/components/jobs/status-catch-up.tsx", import.meta.url), "utf8");
  assert.equal(screen.includes("onSaved(saved.status?.trim() || to)"), true);
  const list = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  assert.equal(list.includes("deskRowsWithStatus"), true);
  assert.equal(list.includes(">Status</h3>"), false);
  assert.equal(board.includes("onSaved={(next) => onStatusSaved?.(next)}"), true);
  assert.equal(board.includes('tone="desk"'), true);
});
