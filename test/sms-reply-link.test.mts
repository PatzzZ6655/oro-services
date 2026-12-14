import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { dayStepFromFacts, departStepLine, leaveDepartCatchHidden, leaveSmsReplyHref, leaveStageMessages, pickLinkedSmsJob, smsJobDepartPrompt, statusSmsDefault } from "@/lib/jobs-app/sms-reply-link";
import { leaveSms, leaveBrand } from "@/lib/platform/leave/plan";
import { findDepartJob, type SmsOpenJob } from "@/lib/sms-reply-jobs";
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

test("a finished job still asks to record a departure until one is stored", () => {
  assert.equal(leaveDepartCatchHidden({}), false);
  assert.equal(leaveDepartCatchHidden({ departedAt: "2026-12-10T06:00:00.000Z" }), true);
  assert.equal(leaveDepartCatchHidden({ visitDepartedAt: "2026-12-10T06:00:00.000Z" }), true);
  assert.equal(leaveDepartCatchHidden({ departSkippedAt: "2026-12-10T06:00:00.000Z" }), true);
  const finished = smsJobDepartPrompt({ status: "Mark as Job Finish", notionDepartedAt: "" });
  assert.equal(finished.showStatus, true);
  assert.equal(finished.step.depart, "none");
  assert.equal(finished.step.leave, "none");
  assert.equal(departStepLine(finished.step), "出发：未记 · 完工：未记");
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const form = readFileSync(new URL("../src/components/internal/sms-reply-form.tsx", import.meta.url), "utf8");
  assert.match(leave, /leaveSmsReplyHref\(requestedJob, headerBusiness, "leave"\)/);
  assert.match(leave, /leaveSkipSmsLabel/);
  assert.match(leave, /action: "skip-depart"/);
  assert.match(leave, /leaveDepartCatchHidden\(profile\)/);
  assert.equal(leave.includes("leaveDepartCatchHidden(profile.status)"), false);
  assert.equal(leave.includes('href="/internal/sms-reply"'), false);
  assert.match(form, /pickLinkedSmsJob\(jobs, initialJobId, initialBusiness\)/);
  assert.match(form, /chooseJob\(found, "", true, initialLeaveStage\)/);
  assert.match(form, /onClick=\{\(\) => void chooseJob\(job\)\}/);
  assert.match(form, /smsJobDepartPrompt\(\{ status: job\.status, notionDepartedAt: job\.departedAt, fromLeaveLink \}\)/);
  const picker = form.slice(form.indexOf('aria-haspopup="listbox"'), form.indexOf('role="listbox"'));
  assert.equal(picker.includes("departStepLine"), false);
  assert.match(form, /selectedJob && dayStep/);
  assert.equal(/smsJobInProgress\(selectedJob\.status\) && dayStep/.test(form), false);
  assert.match(form, /departStepLine\(dayStep\)/);
  const route = readFileSync(new URL("../src/app/internal/api/sms-reply/jobs/route.ts", import.meta.url), "utf8");
  assert.match(route, /findDepartJob\(listed\.body\.jobs, loaded\.jobId, loaded\.business\)/);
  assert.equal(route.includes("item.jobId === loaded.jobId"), false);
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

test("picking an in-progress job shows the departure line and skip without a Leave link", () => {
  const dashed = "43091037-f9ca-81c2-9f1e-ce8e773b1dc2";
  const plain = dashed.replace(/-/g, "");
  const job: SmsOpenJob = {
    business: "emoro",
    jobId: dashed,
    title: "Unit 3",
    address: "Unit 3/936 Station St, Box Hill North",
    status: "In Progress",
    scheduled: "",
    departedAt: "",
  };
  assert.equal(pickLinkedSmsJob([job], plain, "emoro")?.jobId, dashed);
  assert.equal(findDepartJob([job], plain, "emoro")?.jobId, dashed);
  assert.equal(findDepartJob([job], dashed, "emoro")?.jobId, dashed);
  const now = new Date("2026-12-14T03:05:00.000Z");
  const picked = smsJobDepartPrompt({ status: job.status, notionDepartedAt: job.departedAt, fromLeaveLink: false, now });
  assert.equal(picked.view, "depart");
  assert.equal(picked.showStatus, true);
  assert.equal(picked.showSkip, true);
  assert.equal(departStepLine(picked.step), "出发：未记 · 完工：未记");
  const fromUrl = smsJobDepartPrompt({ status: "In Progress", notionDepartedAt: "", fromLeaveLink: false, now });
  assert.deepEqual(fromUrl, picked);
  const fromLeave = smsJobDepartPrompt({ status: "In Progress", notionDepartedAt: "", fromLeaveLink: true, now });
  assert.equal(fromLeave.view, "leave");
  assert.equal(fromLeave.showSkip, false);
  const recorded = smsJobDepartPrompt({ status: "In Progress", notionDepartedAt: "2026-12-14T00:05:00.000Z", fromLeaveLink: false, now });
  assert.equal(recorded.view, "leave");
  assert.equal(recorded.showStatus, true);
  assert.equal(recorded.showSkip, false);
  assert.match(departStepLine(recorded.step), /^出发：已记 /);
});
