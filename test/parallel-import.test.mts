import assert from "node:assert/strict";
import test from "node:test";
import { platformDatabaseDecision, productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { importWindow, melbourneHour, parallelSummary, scheduleCopyCheck } from "@/lib/platform/parallel/report";
import type { Query } from "@/lib/jobs/queries";

test("the production branch is refused before a connection, and the import window is Melbourne daytime", () => {
  assert.equal(platformDatabaseDecision(""), "missing");
  assert.equal(platformDatabaseDecision(`postgres://example/${productionBranchId}`), "refused");
  assert.equal(platformDatabaseDecision("postgres://example/platform"), "check");
  assert.equal(importWindow(6), false);
  assert.equal(importWindow(7), true);
  assert.equal(importWindow(19), true);
  assert.equal(importWindow(20), false);
  assert.equal(Number.isNaN(melbourneHour(new Date("2026-12-01T20:00:00.000Z"))), false);
  const summary = parallelSummary({ imported: 3, edited: 1, invoiceHeadline: "20 张里 0 张一致", scheduleOk: true });
  assert.match(summary, /导入了 3 个工单/);
  assert.match(summary, /日程邮件文字与 Make 一致/);
  assert.equal(scheduleCopyCheck().ok, true);
});

test("platform migrations stay additive and refuse the production branch", async () => {
  const calls: string[] = [];
  const query: Query = async (text) => {
    calls.push(text);
    return [];
  };
  await assert.rejects(() => applyPlatformMigrations(query, productionBranchId, "CREATE TABLE platform.example (id text);"));
  assert.equal(calls.length, 0);
  await applyPlatformMigrations(query, testBranchId, "CREATE TABLE IF NOT EXISTS platform.example (id text)");
  assert.equal(calls.length, 1);
  await assert.rejects(() => applyPlatformMigrations(query, testBranchId, "DROP TABLE platform.jobs"));
});
