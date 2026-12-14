import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { dayStepFromFacts, departStepLine, leaveDepartCatchHidden, leaveSmsReplyHref, leaveStageMessages, pickLinkedSmsJob, statusSmsDefault } from "@/lib/jobs-app/sms-reply-link";
import { leaveSms, leaveBrand } from "@/lib/platform/leave/plan";
import { suggestTemplates } from "@/lib/sms-templates";

const jobId = "43691037-f9ca-8161-ac01-cb28d77fea95";

test("Leave opens SMS reply on the current job", () => {
  assert.equal(leaveSmsReplyHref("", "emoro"), "/internal/sms-reply");
  assert.equal(
    leaveSmsReplyHref(jobId, "emoro"),
    `/internal/sms-reply?job=${encodeURIComponent(jobId)}&business=emoro`,
  );
  assert.equal(leaveSmsReplyHref(jobId, "other"), `/internal/sms-reply?job=${encodeURIComponent(jobId)}`);
  assert.equal(leaveSmsReplyHref(jobId, "emoro", "leave"), `/internal/sms-reply?job=${encodeURIComponent(jobId)}&business=emoro&stage=leave`);
  const jobs = [
    { business: "emoro", jobId, title: "108" },
    { business: "emporo", jobId: "other-job", title: "Other" },
  ];
  assert.equal(pickLinkedSmsJob(jobs, jobId.replace(/-/g, ""), "emoro")?.title, "108");
  assert.equal(pickLinkedSmsJob(jobs, jobId, "emporo"), null);
  assert.equal(pickLinkedSmsJob(jobs, "not-a-job", "emoro"), null);
  assert.equal(pickLinkedSmsJob(jobs, "", "emoro"), null);
  const progress = suggestTemplates("In Progress")[0];
  assert.ok(progress);
  assert.deepEqual(statusSmsDefault("In Progress"), progress);
  assert.equal(statusSmsDefault("Complete"), null);
  assert.equal(statusSmsDefault("Mark as Job Finish"), null);
});

test("a finished job does not ask to record a departure", () => {
  assert.equal(leaveDepartCatchHidden("Mark as Job Finish"), true);
  assert.equal(leaveDepartCatchHidden("Complete"), true);
  assert.equal(leaveDepartCatchHidden("Aftercare"), true);
  assert.equal(leaveDepartCatchHidden("In Progress"), false);
  assert.equal(leaveDepartCatchHidden("New Work Order"), false);
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const form = readFileSync(new URL("../src/components/internal/sms-reply-form.tsx", import.meta.url), "utf8");
  assert.match(leave, /leaveSmsReplyHref\(requestedJob, headerBusiness, "leave"\)/);
  assert.match(leave, /leaveSkipSmsLabel/);
  assert.match(leave, /action: "skip-depart"/);
  assert.match(leave, /leaveDepartCatchHidden\(profile\.status\)/);
  assert.equal(leave.includes('href="/internal/sms-reply"'), false);
  assert.match(form, /pickLinkedSmsJob\(jobs, initialJobId, initialBusiness\)/);
  assert.match(form, /chooseJob\(found, "", true\)/);
  assert.match(form, /statusSmsDefault\(job\.status\)/);
  assert.match(form, /smsSkipLeaveLabel/);
  assert.match(form, /smsBackDepartLabel/);
  assert.match(form, /!leaveStage && !departAsk/);
  assert.match(form, /action: "skip-depart"/);
  const now = new Date("2026-12-14T03:05:00.000Z");
  assert.equal(departStepLine(dayStepFromFacts({ now })), "出发：未记 · 完工：未记");
  const recorded = dayStepFromFacts({ now, departedAt: "2026-12-14T00:05:00.000Z" });
  assert.equal(recorded.depart, "recorded");
  assert.match(departStepLine(recorded), /^出发：已记 \d{2}:\d{2} · 完工：未记$/);
  assert.equal(departStepLine(dayStepFromFacts({ now, departedAt: "2026-12-14T00:05:00.000Z", skipped: true })), "出发：已跳过 · 完工：未记");
  const messages = leaveStageMessages({ name: "Zhu Yu", business: "emoro", address: "108 Test St" });
  assert.equal(messages[0]?.text, leaveSms({ name: "Zhu Yu", brand: leaveBrand("emoro"), address: "108 Test St", outcome: "complete" }));
  assert.equal(messages[1]?.text, leaveSms({ name: "Zhu Yu", brand: leaveBrand("emoro"), address: "108 Test St", outcome: "return" }));
  assert.equal(messages.length, 2);
});
