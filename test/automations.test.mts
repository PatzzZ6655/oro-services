import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { planAction } from "@/lib/platform/automations/actions";
import { compareInvoice, compareLeave, compareSchedule } from "@/lib/platform/automations/compare";
import { introActions, leaveActions, overdueActions, overdueEligible, placeholderContactName, placeholderContactPhone, reminderBody, reminderDate, scheduleActions, scheduleEmailBody, scheduleEventBody, type ScheduleShadow } from "@/lib/platform/automations/flows";
import { sampleInvoices, sampleReport, testEmail, testPhone } from "@/lib/platform/automations/sample";
import { applyAutomationSchema, rememberedBranch, saveShadowRun } from "@/lib/platform/automations/store";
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
  assert.equal(report.compare.filter((row) => row.match).length, 6);
  assert.equal(report.compare.filter((row) => !row.match).length, 2);
  assert.equal(compareInvoice(sampleInvoices[0]!, "2026-11-30").match, false);
  assert.throws(() => assertShadowBranch(productionBranchId), /production/);
  assert.doesNotThrow(() => assertShadowBranch(testBranchId));
  assert.equal(rememberedBranch("br-soft-paper-a7pdzxfd"), testBranchId);
  assert.equal(rememberedBranch(null), "");
  assert.throws(() => assertShadowBranch(rememberedBranch(productionBranchId)), /production/);
});

test("a reminder is due on day 45, and a later status still counts once it was sent", () => {
  const emoroRun = "2026-11-07T12:08:00.000Z";
  const emporoRun = "2026-11-29T09:32:00.000Z";
  const emoro = { id: "emb", business: "emoro" as const, invoiceNumber: "EMB_INV_0113", status: "Sent (Final Tax Invoice)", issueDate: "2026-09-23", address: "1 Test Street", pmEmail: testEmail, reminderSent: false };
  const emporo = { ...emoro, id: "emp", business: "emporo" as const, invoiceNumber: "EMP_INV_0133", issueDate: "2026-10-15" };
  assert.equal(overdueEligible(emoro, emoroRun), true);
  assert.equal(overdueEligible(emoro, "2026-11-07T00:00:00.000Z"), false);
  assert.equal(overdueEligible(emporo, emporoRun), true);
  const paid = compareInvoice({ ...emoro, status: "Paid", reminderSent: true }, "2026-11-30T12:08:00.000Z");
  const overdue = compareInvoice({ ...emoro, status: "Overdue", reminderSent: true }, emoroRun);
  const debt = compareInvoice({ ...emporo, status: "Bad Debt", reminderSent: true }, emporoRun);
  assert.equal(paid.match, true);
  assert.match(paid.reason, /Reminder ticked and issue\+45 passed \(historical send\)/);
  assert.equal(paid.reason.includes("status at send"), false);
  assert.equal(overdue.match, true);
  assert.equal(debt.match, true);
  assert.equal(compareInvoice({ ...emoro, reminderSent: true }, "2026-11-06T12:08:00.000Z").match, false);
  const flagged = { ...emoro, needsFollowUp: true };
  assert.equal(flagged.status, "Sent (Final Tax Invoice)");
  assert.equal(overdueEligible(flagged, emoroRun), true);
  const flaggedActions = overdueActions(flagged, emoroRun);
  assert.equal(flaggedActions[0]?.type, "email");
  assert.match(flaggedActions[0]?.payload.subject ?? "", /Invoice Payment Reminder/);
  assert.equal(flaggedActions.some((action) => action.type === "notion-mirror"), true);
  const body = overdueActions(emoro, emoroRun)[0]?.payload.body ?? "";
  assert.equal(body, reminderBody("emoro", "EMB_INV_0113", "1 Test Street"));
  assert.match(body, /^Hi there, \nThis is a gentle reminder/);
  assert.match(body, /Kind regards,\nEmoro Building $/);
  const plumbing = reminderBody("emporo", "EMP_INV_0133", "2 Test Street");
  assert.match(plumbing, /^Dear Team, \n/);
  assert.match(plumbing, /Kind regards,\nEmporo Plumbing$/);
  assert.equal(plumbing.includes("Hi there"), false);
});

test("leave mirrors the Make job write and does not draft an invoice", () => {
  const complete = leaveActions({ id: "job", business: "emoro", address: "1 Test Street", outcome: "complete", rework: false, observedStatus: "Mark as Job Finish" });
  const rework = leaveActions({ id: "job", business: "emoro", address: "1 Test Street", outcome: "complete", rework: true, observedStatus: "Mark as Job Finish" });
  const returned = leaveActions({ id: "job", business: "emporo", address: "2 Test Street", outcome: "return", rework: false, observedStatus: "In Progress" });
  assert.equal(complete.some((action) => action.type === "doc-generate"), false);
  assert.equal(rework.some((action) => action.type === "doc-generate"), false);
  assert.deepEqual(complete.map((action) => action.payload.value), ["Mark as Job Finish", "leave time"]);
  assert.deepEqual(rework.map((action) => action.payload.value), ["Mark as Job Finish", "leave time"]);
  assert.equal(returned[0]?.payload.value, "Return visit needed");
  assert.equal(returned.some((action) => action.payload.field === "Status"), false);
  assert.equal(compareLeave({ id: "job", business: "emoro", address: "1 Test Street", outcome: "complete", rework: true, observedStatus: "Mark as Job Finish" }).match, true);
  assert.equal(compareLeave({ id: "job", business: "emporo", address: "2 Test Street", outcome: "return", rework: false, observedStatus: "In Progress" }).match, true);
  const shadow = readFileSync(new URL("../scripts/platform-shadow.mts", import.meta.url), "utf8");
  const fields = readFileSync(new URL("../db/migrations/006_platform_shadow_fields.sql", import.meta.url), "utf8");
  assert.match(shadow, /SELECT current_setting\('neon\.branch_id', true\) AS branch/);
  assert.equal(shadow.includes("neon.branch_id()"), false);
  assert.match(shadow, /@neondatabase\/serverless/);
  assert.equal(shadow.includes("new pg.Pool"), false);
  assert.equal(shadow.includes("connectionUrl.includes"), false);
  assert.match(fields, /ADD COLUMN IF NOT EXISTS reminder_send/);
  assert.match(fields, /ADD COLUMN IF NOT EXISTS pm_email/);
  assert.match(fields, /ADD COLUMN IF NOT EXISTS intro_email_status/);
  assert.equal(fields.includes("DROP"), false);
  assert.equal(fields.includes("UPDATE"), false);
});

function booked(overrides: Partial<ScheduleShadow> = {}): ScheduleShadow {
  return {
    id: "job",
    business: "emoro",
    address: "1 Test Street",
    scheduledStart: "2026-12-01T09:00:00.000+11:00",
    scheduledEnd: "2026-12-01T10:30:00.000+11:00",
    contactName: "Test Tenant",
    contactPhone: testPhone,
    tenants: [{ name: "Test Tenant", phone: testPhone }],
    jobDescription: "Leaking tap",
    priority: "High",
    recipient: testEmail,
    calendarEventId: "",
    emailThreadId: "",
    scheduleEmailSent: false,
    ...overrides,
  };
}

test("a schedule creates the calendar event and the legacy email only once", () => {
  const created = scheduleActions(booked());
  assert.equal(created[0]?.executed, false);
  assert.equal(created[0]?.payload.summary, "1 Test Street_Schedule Created");
  assert.equal(created[0]?.payload.end, "2026-12-01T10:30:00.000+11:00");
  assert.equal(created[0]?.payload.location, "1 Test Street");
  assert.equal(created[0]?.payload.colorId, "6");
  assert.equal(created[0]?.payload.reminderMethod, "popup");
  assert.equal(created[0]?.payload.reminderMinutes, "60");
  assert.match(created[0]?.payload.description ?? "", /Depart: https:\/\/www\.orosvc\.com\/jobs\/depart\?job=job/);
  assert.match(created[0]?.payload.description ?? "", /Photos: https:\/\/www\.orosvc\.com\/jobs\/photos\?job=job/);
  assert.match(created[0]?.payload.description ?? "", /Depart: https:\/\/www\.orosvc\.com\/jobs\/depart/);
  assert.match(created[0]?.payload.description ?? "", /Leave: https:\/\/www\.orosvc\.com\/jobs\/leave/);
  assert.match(created[0]?.payload.description ?? "", /Photos: https:\/\/www\.orosvc\.com\/jobs\/photos/);
  assert.equal(created[0]?.payload.description, scheduleEventBody(booked()));
  assert.match(created[0]?.payload.description ?? "", /maps\/dir\/\?api=1&destination=1%20Test%20Street/);
  assert.match(created[0]?.payload.description ?? "", new RegExp(`Test Tenant — ${testPhone}`));
  assert.match(created[0]?.payload.description ?? "", /https:\/\/www\.orosvc\.com\/sms\?to=0430016655/);
  assert.match(created[0]?.payload.description ?? "", /Leaking tap/);
  assert.match(created[0]?.payload.description ?? "", /Priority: High/);
  assert.match(created[0]?.payload.description ?? "", /https:\/\/www\.notion\.so\/job/);
  assert.equal(created[1]?.payload.to, testEmail);
  assert.equal(created[1]?.payload.bcc, "info.emoro@orosvc.com");
  assert.equal(created[1]?.payload.subject, "Job Scheduled_ 1 Test Street_Emoro Building");
  assert.equal(created[1]?.payload.body, scheduleEmailBody(booked(), booked().scheduledStart, booked().scheduledEnd));
  assert.equal(created.some((action) => action.type === "sms-draft"), false);
  const stored = scheduleActions(booked({ calendarEventId: "event-1", scheduleEmailSent: true }));
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.payload.summary, "1 Test Street_Schedule Updated");
  assert.equal(compareSchedule(booked({ calendarEventId: "event-1", scheduleEmailSent: true })).match, true);
  assert.equal(compareSchedule(booked()).match, false);
  const threaded = scheduleActions(booked({ emailThreadId: "thread-1" }));
  assert.equal(threaded.some((action) => action.type === "email"), false);
  const plumbing = scheduleActions(booked({ business: "emporo", scheduleEmailSent: true, calendarEventId: "" }));
  assert.equal(plumbing.some((action) => action.type === "email"), true);
  assert.equal(plumbing.find((action) => action.type === "email")?.payload.subject, "Job Scheduled_1 Test Street_Emporo Plumbing");
  assert.match(plumbing.find((action) => action.type === "email")?.payload.body ?? "", /Emporo Plumbing Calendar\. \n\nStart Date\/Time:   \n/);
  assert.equal(plumbing[0]?.payload.location, "1 Test Street");
  assert.equal(plumbing[0]?.payload.colorId, "9");
  assert.equal(plumbing[0]?.payload.reminderMinutes, "60");
  assert.match(plumbing[0]?.payload.description ?? "", /Test Tenant — /);
  const hidden = scheduleEventBody(booked({
    tenants: [
      { name: "Unknown*", phone: "0400000000" },
      { name: "Vacant", phone: "0411111111" },
      { name: "Unknow", phone: testPhone },
      { name: "Ada Tenant", phone: "0400000000" },
    ],
    contactName: "Tenant Name",
    contactPhone: testPhone,
  }));
  assert.equal(hidden.includes("Unknown"), false);
  assert.equal(hidden.includes("Vacant"), false);
  assert.equal(hidden.includes("Unknow"), false);
  assert.equal(hidden.includes("Ada"), false);
  assert.equal(hidden.includes("0400000000"), false);
  assert.equal(hidden.includes(testPhone), false);
  assert.equal(placeholderContactName("Unknown*"), true);
  assert.equal(placeholderContactPhone("0400 000 000"), true);
  assert.equal(placeholderContactPhone("0411 111 111"), true);
  assert.equal(placeholderContactPhone(testPhone), false);
  const open = scheduleActions(booked({ scheduledEnd: "" }));
  assert.equal(open[0]?.payload.end, "2026-12-01T10:00:00.000+11:00");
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
  await query(`CREATE TABLE IF NOT EXISTS platform.invoices (notion_id text PRIMARY KEY)`);
  await query(`CREATE TABLE IF NOT EXISTS platform.jobs (notion_id text PRIMARY KEY)`);
  await applyAutomationSchema(query, migration);
  await query(`INSERT INTO platform.invoices (notion_id, reminder_send, pm_email) VALUES ('inv', true, 'pm@example.com')`);
  await query(`INSERT INTO platform.jobs (notion_id, intro_email_status) VALUES ('job', 'queued')`);
  const invoice = await query<{ reminder_send: boolean; pm_email: string }>(`SELECT reminder_send, pm_email FROM platform.invoices`);
  const job = await query<{ intro_email_status: string }>(`SELECT intro_email_status FROM platform.jobs`);
  assert.equal(invoice[0]?.reminder_send, true);
  assert.equal(invoice[0]?.pm_email, "pm@example.com");
  assert.equal(job[0]?.intro_email_status, "queued");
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
