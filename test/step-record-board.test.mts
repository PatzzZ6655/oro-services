import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookedFromSchedule, deskScheduledFrom, scheduledStampFromVisits } from "@/lib/jobs-app/schedule-sync";
import { overlayDeskScheduled } from "@/lib/platform/jobs/schedule-sync-store";
import { deskShortDate } from "@/lib/jobs-app/desk-list";
import { deskStepItems, jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import {
  boardStepKeys,
  calendarChangeStepKey,
  isVacantJob,
  skipLabel,
  smsOutcomeStepKey,
  standardMainline,
  stepLibrary,
  suggestNextSteps,
  vacantMainline,
} from "@/lib/jobs-app/step-library";
import { boardRows, createMemoryStepLog, inferredStepEntries } from "@/lib/jobs-app/step-log";
import { firstBookingNotionProperties } from "@/lib/jobs-app/first-booking-sent";
import { planStepSkip } from "@/lib/jobs-app/step-skip";
import { applySmsPurpose, type SmsPurposeApplyDeps } from "@/lib/sms-purpose-apply";
import type { JobRecord } from "@/lib/jobs-app/job-record";
import { departNextStatus } from "@/lib/platform/depart/plan";
import { leaveJobStatus } from "@/lib/platform/leave/plan";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function job(status: string): JobRecord {
  return {
    business: "emoro",
    jobId,
    title: "TEST tap",
    address: "1 Test Street",
    status,
    scheduled: "",
    vacant: false,
    keyPickupDate: "",
    keyEmailStatus: "",
    keysReturned: false,
    keysReturnedAt: "",
    neighbour: "none",
    neighbourAt: "",
    description: "",
    customer: "Pat",
    pmEmail: "",
    pmPhone: "",
    contacts: [{ pageId: "c1", name: "Test Tenant", phone: "0430016655", email: "", role: "tenant", googleStatus: "" }],
  };
}

test("the step library covers all 8 categories and both mainlines", () => {
  const categories = new Set(stepLibrary.map((step) => step.category));
  assert.deepEqual([...categories].sort(), ["aftersales", "completion", "contacting", "intake", "neighbour", "onsite", "quoting", "vacant"]);
  assert.equal(standardMainline.includes("intro_email"), true);
  assert.deepEqual([...vacantMainline], ["set_key_pickup", "notify_office_pm", "add_to_calendar", "keys_collected", "keys_returned", "completion_email"]);
  assert.equal(skipLabel, "Skip");
  assert.equal(stepLibrary.every((step) => step.suggestedActions.length >= 2), true);
});

test("vacant, neighbour, and no-email adaptations change the board and checklist", () => {
  const vacant = { jobId, business: "emoro", status: "Job Key Appointing", contactState: "vacant_key_pickup", contactParty: "vacant" };
  assert.equal(isVacantJob(vacant), true);
  assert.deepEqual(boardStepKeys(vacant), [...vacantMainline]);
  const neighbour = boardStepKeys({ jobId, business: "emoro", status: "Quoting", neighbour: true, fence: true });
  assert.equal(neighbour.includes("contact_neighbour"), true);
  assert.equal(neighbour.includes("neighbour_notice"), true);
  const muted = suggestNextSteps("intro_email", { jobId, business: "emoro", status: "New Work Order", hasEmail: false, hasPhone: true });
  assert.equal(muted.noEmail, true);
  assert.equal(muted.actions.some((action) => action.kind === "email" && action.muted && action.label.includes("No email (Skip)")), true);
  assert.equal(muted.actions[0]?.kind === "call" || muted.actions[0]?.kind === "sms" || muted.actions[0]?.kind === "calendar", true);
  const suggestion = suggestNextSteps("book_1", { jobId, business: "emoro", status: "Contacting Tenant 1", hasEmail: true });
  assert.equal(suggestion.defaultStatus, "Scheduled");
  assert.equal(suggestion.actions.length >= 3 && suggestion.actions.length <= 5, true);
  assert.equal(suggestion.moreActions.length > 0, true);
});

test("job_step_log is append-only, keeps history, and undo is a soft delete", () => {
  const store = createMemoryStepLog();
  store.append({ jobId, business: "emoro", stepKey: "book_1", outcome: "booked", contactId: "", contactLabel: "", recordedAt: "2026-12-20T01:00:00.000Z", appointmentAt: "2026-12-21T09:00:00.000Z", source: "calendar", note: "", checklist: {} });
  store.append({ jobId, business: "emoro", stepKey: "cancel_visit", outcome: "cancelled", contactId: "", contactLabel: "", recordedAt: "2026-12-20T02:00:00.000Z", appointmentAt: "", source: "calendar", note: "", checklist: {} });
  store.append({ jobId, business: "emoro", stepKey: "book_1", outcome: "booked", contactId: "", contactLabel: "", recordedAt: "2026-12-20T03:00:00.000Z", appointmentAt: "2026-12-22T10:00:00.000Z", source: "calendar", note: "", checklist: {} });
  const listed = store.list(jobId);
  assert.equal(listed.filter((entry) => entry.stepKey === "book_1").length, 2);
  const board = boardRows({ jobId, business: "emoro", stepKeys: ["book_1", "cancel_visit"], logs: listed });
  assert.equal(board.find((row) => row.stepKey === "book_1")?.count, 2);
  assert.equal(board.find((row) => row.stepKey === "book_1")?.latest?.appointmentAt, "2026-12-22T10:00:00.000Z");
  const latest = listed.find((entry) => entry.stepKey === "book_1");
  store.undo(latest!.id, "2026-12-20T04:00:00.000Z");
  const afterUndo = boardRows({ jobId, business: "emoro", stepKeys: ["book_1"], logs: store.list(jobId) });
  assert.equal(afterUndo[0]?.count, 1);
  const updated = store.updateChecklist(store.list(jobId)[0]!.id, { jobStatus: { chosen: "Scheduled", applied: true }, items: { "email-confirm": "skipped" } });
  assert.equal(updated?.checklist.items?.["email-confirm"], "skipped");
});

test("existing inferred ticks still display with zero backfill", () => {
  const inferred = inferredStepEntries(jobId, "emoro", {
    introStatus: "sent",
    introAt: "2026-12-10T01:00:00.000Z",
    firstBookingAt: "2026-12-10T02:00:00.000Z",
    scheduled: "2026-12-12T09:00",
    departedAt: "2026-12-12T09:10:00.000Z",
    completedAt: "2026-12-12T11:00:00.000Z",
    completionEmailed: true,
    keysReturned: true,
  });
  assert.equal(inferred.some((entry) => entry.stepKey === "intro_email"), true);
  assert.equal(inferred.some((entry) => entry.stepKey === "book_1"), true);
  const skipped = inferredStepEntries(jobId, "emoro", { introSkippedAt: "2026-12-10T01:00:00.000Z", bookSkippedAt: "2026-12-10T03:00:00.000Z" });
  assert.equal(skipped.find((entry) => entry.stepKey === "intro_email")?.outcome, "skipped");
});

test("post-SMS, post-calendar, and post-call map onto the same step keys", () => {
  assert.equal(smsOutcomeStepKey("sent", { jobId, business: "emoro", status: "New Work Order" }), "first_contact_sms");
  assert.equal(smsOutcomeStepKey("no_answer", { jobId, business: "emoro", status: "Quoting" }), "quoting_contact_1");
  assert.equal(calendarChangeStepKey("book", 0, false), "book_1");
  assert.equal(calendarChangeStepKey("change", 1, false), "reschedule");
  assert.equal(calendarChangeStepKey("cancel", 1, false), "cancel_visit");
  assert.equal(calendarChangeStepKey("book", 0, true), "quoting_book_1");
  const panel = readFileSync(new URL("../src/components/sms/sms-purpose-panel.tsx", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const job = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.match(panel, /appendStepLog/);
  assert.match(panel, /Skip/);
  assert.match(panel, /visibilitychange/);
  assert.match(calendar, /calendarChangeStepKey/);
  assert.match(calendar, /CallReturnPrompt/);
  assert.match(job, /StepsBoard/);
  assert.match(job, /writeCallPending/);
  assert.equal(panel.includes("这次不记"), false);
  assert.equal(panel.includes("Don't record this time"), false);
});

test("Depart, Leave, SMS, booking, and Skip Book a time no longer auto-mutate jobs.status", async () => {
  const booking = firstBookingNotionProperties({ currentStatus: "New Work Order", existingAt: "", now: "2026-12-10T01:20:00.000Z" });
  assert.equal(booking.properties.Status, undefined);
  assert.equal(booking.status, "New Work Order");
  const skip = planStepSkip({ step: "book", status: "New Work Order", quoteFirst: true, now: "2026-12-10T01:20:00.000Z" });
  assert.equal(skip.notion, null);
  assert.equal(skip.status, "New Work Order");
  const writes: Record<string, unknown>[] = [];
  const deps: SmsPurposeApplyDeps = {
    loadJob: async () => ({ ok: true, job: job("New Work Order") }),
    patchJob: async (_id, properties) => {
      writes.push(properties);
      return true;
    },
    rememberStatus: async () => undefined,
    recordChase: async () => undefined,
    recordAfterSales: async () => ({ ok: true, message: "Updated to After-sales / Warranty" }),
    saveStepMode: async () => true,
    now: () => "2026-12-21T01:00:00.000Z",
  };
  const saved = await applySmsPurpose({ business: "emoro", jobId, purpose: "quoting" }, deps);
  assert.equal(saved.ok, true);
  assert.equal(saved.jobStatus, "New Work Order");
  assert.equal(writes.length, 0);
  const depart = readFileSync(new URL("../src/lib/platform/depart/run.ts", import.meta.url), "utf8");
  const leave = readFileSync(new URL("../src/lib/platform/leave/run.ts", import.meta.url), "utf8");
  const skipDepart = readFileSync(new URL("../src/lib/jobs-app/open-departure.ts", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../src/app/jobs/api/schedule/route.ts", import.meta.url), "utf8");
  assert.equal(depart.includes("jobProperties.Status"), false);
  assert.equal(leave.includes("properties.Status ="), false);
  assert.equal(leave.includes("Status: { select"), false);
  assert.equal(skipDepart.includes("Status: { select"), false);
  assert.equal(schedule.includes("Notion status:"), false);
  assert.equal(departNextStatus(1, "New Work Order", "repair"), "In Progress");
  assert.equal(leaveJobStatus("In Progress", "complete"), "Mark as Job Finish");
});

test("booking, reschedule, and delete stay visible on /jobs/list Scheduled and Book a time", () => {
  assert.equal(scheduledStampFromVisits([{ visit_date: "2026-12-22", visit_time: "09:00" }]), "2026-12-22T09:00");
  assert.equal(scheduledStampFromVisits([]), "");
  assert.equal(deskScheduledFrom("", "2026-12-22T09:00"), "2026-12-22T09:00");
  assert.equal(deskScheduledFrom("2026-12-20", ""), "2026-12-20");
  const booked = overlayDeskScheduled([{ jobId, scheduled: "" }], new Map([[jobId, "2026-12-22T09:00"]]));
  assert.equal(booked[0]?.scheduled, "2026-12-22T09:00");
  assert.equal(deskShortDate(booked[0]?.scheduled ?? ""), "22 Dec 2026");
  assert.equal(bookedFromSchedule(booked[0]?.scheduled), true);
  const steps = deskStepItems({ status: "Contacting Tenant 0", scheduled: booked[0]?.scheduled, introStatus: "sent" }, jobStepLinks({ jobId, business: "emoro" }));
  assert.equal(steps.find((step) => step.id === "book")?.text, "✓ Book a time");
  const view = jobNextView({ status: "Contacting Tenant 0", scheduled: booked[0]?.scheduled, introStatus: "sent", smsOpened: true, hasTenantPhone: true }, jobStepLinks({ jobId, business: "emoro", smsHref: "/sms", bookingAllowed: true }));
  assert.equal(view.items.find((item) => item.id === "book")?.state, "done");
  const moved = overlayDeskScheduled([{ jobId, scheduled: "2026-12-22T09:00" }], new Map([[jobId, "2026-12-23T10:00"]]));
  assert.equal(moved[0]?.scheduled, "2026-12-23T10:00");
  const cleared = overlayDeskScheduled([{ jobId, scheduled: "" }], new Map());
  assert.equal(cleared[0]?.scheduled, "");
  assert.equal(deskShortDate(cleared[0]?.scheduled ?? "") || "—", "—");
  const afterCancel = deskStepItems({ status: "Contacting Tenant 0", scheduled: "", introStatus: "sent" }, jobStepLinks({ jobId, business: "emoro" }));
  assert.equal(afterCancel.find((step) => step.id === "book")?.text, "Book a time");
  const bookingApply = readFileSync(new URL("../src/lib/job-status/booking-apply.ts", import.meta.url), "utf8");
  const deskLoad = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  assert.match(bookingApply, /syncJobScheduledAt/);
  assert.match(deskLoad, /overlayDeskScheduled/);
  assert.match(deskLoad, /loadVisitScheduleMap/);
});

test("migration 054 creates the append-only step log and keys_collected_at", () => {
  const sql = readFileSync(new URL("../db/migrations/054_job_step_log.sql", import.meta.url), "utf8");
  assert.match(sql, /platform\.job_step_log/);
  assert.match(sql, /checklist_json jsonb/);
  assert.match(sql, /deleted_at timestamptz/);
  assert.match(sql, /keys_collected_at timestamptz/);
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.match(route, /appendStepLog/);
  assert.match(route, /updateStepChecklist/);
  assert.match(route, /undoStepLog/);
  assert.match(route, /listStepLog/);
  assert.match(route, /updateJobStepChecklist\(\{ id: logId, jobId, business, checklist \}\)/);
  assert.match(route, /undoJobStepLog\(\{ id: logId, jobId, business \}\)/);
});
