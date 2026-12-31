import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { boardRows, inferredStepEntries, persistableStepLogId, stepOutcomeDisplay, type StepLogEntry } from "@/lib/jobs-app/step-log";

const jobId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
function log(patch: Partial<StepLogEntry>): StepLogEntry {
  return { id: "log-example", jobId, business: "emoro", stepKey: "first_contact_call", outcome: "done", contactId: "", contactLabel: "", recordedAt: "2026-12-20T01:00:00Z", appointmentAt: "", source: "manual", note: "", checklist: {}, deletedAt: "", ...patch };
}
const source = (name: string) => readFileSync(new URL("../src/components/jobs/" + name + ".tsx", import.meta.url), "utf8");

test("no answer, cancelled, rescheduled and unknown outcomes never appear as completed", () => {
  for (const outcome of ["no_answer", "cancelled", "rescheduled", "queued", "unrecognised", "skipped"]) assert.equal(stepOutcomeDisplay(outcome).done, false);
  for (const outcome of ["done", "sent", "booked"]) assert.equal(stepOutcomeDisplay(outcome).done, true);
  const rows = boardRows({ jobId, business: "emoro", stepKeys: ["first_contact_call"], logs: [log({ outcome: "no_answer" }), log({ stepKey: "cancel_visit", outcome: "cancelled" })] });
  assert.equal(rows[0]?.done, false);
  assert.equal(rows[0]?.outcomeLabel, "No answer");
  assert.equal(rows.find(r => r.stepKey === "cancel_visit")?.outcomeLabel, "Cancelled");
});

test("queued email, actual departure and actual completion do not imply successful SMS or photos", () => {
  const rows = inferredStepEntries(jobId, "emoro", { introStatus: "queued", introAt: "2026-12-20", departedAt: "2026-12-20", completedAt: "2026-12-21" });
  assert.equal(rows.find(r => r.stepKey === "intro_email")?.outcome, "queued");
  assert.equal(rows.find(r => r.stepKey === "depart_sms")?.outcome, "departure_recorded");
  assert.equal(rows.find(r => r.stepKey === "photos_leave")?.outcome, "completion_recorded");
  assert.ok(rows.every(r => !stepOutcomeDisplay(r.outcome).done));
  const booking = inferredStepEntries(jobId, "emoro", { scheduled: "2026-12-22T10:00" })[0];
  assert.equal(booking?.recordedAt, "");
  assert.equal(booking?.appointmentAt, "2026-12-22T10:00");
});

test("history preserves valid actual logs and never counts inferred snapshots as duplicates or cross-job entries", () => {
  const rows = boardRows({ jobId, business: "emoro", stepKeys: ["intro_email", "first_contact_call"], logs: [
    log({ stepKey: "intro_email", outcome: "sent" }),
    log({ id: "foreign-business", business: "emporo", outcome: "done" }),
    log({ id: "foreign-job", jobId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" }),
    log({ id: "deleted", deletedAt: "2026-12-21" }),
    log({ id: "real-reschedule", stepKey: "reschedule", outcome: "rescheduled" }),
  ], inferred: { introStatus: "sent", introAt: "2026-12-20" } });
  const intro = rows.find(r => r.stepKey === "intro_email");
  assert.equal(intro?.count, 1);
  assert.equal(intro?.inferred, false);
  assert.equal(rows.find(r => r.stepKey === "first_contact_call")?.count, 0);
  assert.equal(rows.find(r => r.stepKey === "reschedule")?.count, 1);
  const conflict = boardRows({ jobId, business: "emoro", stepKeys: ["intro_email"], logs: [log({ stepKey: "intro_email", outcome: "skipped" })], inferred: { introStatus: "sent" } });
  assert.equal(conflict[0]?.snapshotOutcomeLabel, "Sent");
  assert.equal(conflict[0]?.count, 1);
});

test("checklist opening only navigates, explicit confirmation is the only completion action", () => {
  const text = source("next-step-checklist");
  const anchors = [...text.matchAll(/<a\b[^>]*>/g)].map(r => r[0]);
  assert.ok(anchors.length > 0);
  assert.ok(anchors.every(anchor => !anchor.includes("mark(") && !anchor.includes("postJobs")));
  assert.match(text, /Confirm completed/);
  assert.match(text, /<StatusCatchUp/);
  assert.doesNotMatch(text, /action: "appendStepLog"|action: "statusApply"/);
  for (const id of ["", "local", "inferred:book_1"]) assert.equal(persistableStepLogId(id), false);
  assert.equal(persistableStepLogId("log-example"), true);
});

test("rendering a field result or quote draft cannot append a completed step", () => {
  const field = source("field-step-checklist");
  assert.doesNotMatch(field, /useEffect/);
  assert.match(field, /onClick=\{\(\) => void confirm\(\)\}/);
  assert.match(field, /if \(!result\.log\?\.id\)/);
  assert.doesNotMatch(source("quote-wizard"), /FieldStepChecklist/);
  const call = source("step-trigger");
  assert.match(call, /pending\?\.business === business/);
  assert.match(call, /onRecorded=\{\(\) => clearCallPending\(jobId\)\}/);
  assert.match(call, /if \(!saved\.log\?\.id\)/);
});
