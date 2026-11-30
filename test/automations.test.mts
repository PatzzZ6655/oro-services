import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "pg-mem";
import type { Query } from "@/lib/jobs/queries";
import { planAction } from "@/lib/platform/automations/actions";
import { compareInvoice } from "@/lib/platform/automations/compare";
import { introActions, overdueActions, reminderDate } from "@/lib/platform/automations/flows";
import { sampleInvoices, sampleReport, testEmail, testPhone } from "@/lib/platform/automations/sample";
import { applyAutomationSchema, saveShadowRun } from "@/lib/platform/automations/store";
import { assertShadowBranch, hookPrefix, productionBranchId, testBranchId } from "@/lib/platform/automations/types";

const migration = readFileSync(new URL("../db/migrations/005_platform_automations.sql", import.meta.url), "utf8");

test("shadow actions are not sent, and a live flag still has no sender", () => {
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    called = true;
    throw new Error("network");
  };
  try {
    const email = planAction({ type: "email", summary: "Reminder", payload: { to: testEmail, body: "unpaid" } }, {});
    const sms = planAction({ type: "sms-draft", summary: "Draft only", payload: { to: testPhone, body: "test" } }, { PLATFORM_AUTOMATION_LIVE: "1" });
    assert.equal(email.executed, false);
    assert.match(email.reason, /Shadow mode/);
    assert.equal(sms.executed, false);
    assert.match(sms.reason, /not implemented/);
    assert.equal(called, false);
    assert.equal(hookPrefix("https://example.test/hook/abc123xyz"), "abc123");
    assert.equal(hookPrefix("https://example.test/hook/abc123xyz").includes("http"), false);
  } finally {
    globalThis.fetch = original;
  }
});

test("the three shadow flows match the sample and refuse the production branch", () => {
  assert.equal(reminderDate("2026-09-01"), "2026-10-16");
  const due = overdueActions(sampleInvoices[0]!, "2026-11-30");
  assert.equal(due[0]?.payload.to, testEmail);
  assert.equal(due.some((action) => action.type === "sms-draft"), false);
  assert.equal(overdueActions(sampleInvoices[2]!, "2026-11-30").length, 0);
  const intro = introActions({ id: "job", business: "emoro", address: "1 Test Street", brand: "Emoro Building", status: "queued", description: "Leaking tap", tenantEmail: testEmail, tenantName: "Test" });
  assert.match(intro[0]?.payload.subject ?? "", /Repair Request At 1 Test Street/);
  const report = sampleReport();
  assert.equal(report.compare.filter((row) => row.match).length, 5);
  assert.equal(report.compare.filter((row) => !row.match).length, 2);
  assert.equal(compareInvoice(sampleInvoices[0]!, "2026-11-30").match, false);
  assert.throws(() => assertShadowBranch(productionBranchId), /production/);
  assert.doesNotThrow(() => assertShadowBranch(testBranchId));
});

test("a shadow run can be stored on the test branch shape", async () => {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const query: Query = async (text, params = []) => {
    if (/^\s*create\s+/i.test(text)) {
      db.public.none(text);
      return [];
    }
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
  await applyAutomationSchema(query, migration);
  await saveShadowRun(query, testBranchId, {
    id: "run-1",
    automationId: "invoice-overdue-reminder",
    inputs: testPhone,
    actions: "[]",
    payloads: testEmail,
    errors: "[]",
    compareReport: "[]",
  });
  const rows = await query<{ mode: string; inputs: string }>(`SELECT mode, inputs FROM platform.automation_runs`);
  assert.equal(rows[0]?.mode, "shadow");
  assert.equal(rows[0]?.inputs, testPhone);
  await assert.rejects(() => saveShadowRun(query, productionBranchId, { id: "nope", automationId: "invoice-overdue-reminder", inputs: "", actions: "", payloads: "", errors: "", compareReport: "" }), /production/);
});
