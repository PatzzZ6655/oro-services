import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chaseWaitMs } from "@/lib/job-status/chase";
import { skippedStepLabel } from "@/lib/intro-chip";
import { findMissedSteps } from "@/lib/platform/aftercare/monitor";
import { leaveJobStatus } from "@/lib/platform/leave/plan";
import { departNextStatus, statusAfterSkippedDepart } from "@/lib/platform/depart/plan";
import {
  bookingSmsButton,
  deskStepItems,
  deskStepLines,
  jobContactLine,
  jobNextView,
  jobNotionHref,
  jobStepLinks,
  jobsToDo,
  schedulePageNextView,
  stuckContactWaitMs,
  type JobStepFacts,
  type TodoJob,
} from "@/lib/jobs-app/next-step";
import { departTickAt } from "@/lib/jobs-app/visit-departed";
import { clearNewJobLabel } from "@/lib/new-job-clear";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const links = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms/choose?who=Siavash", bookingAllowed: true });
const realLinks = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms/choose?who=Siavash", bookingAllowed: false });

function view(facts: JobStepFacts, bookingAllowed = true) {
  return jobNextView(facts, bookingAllowed ? links : realLinks);
}

test("the chase wait used for a job with no booking is one day", () => {
  assert.equal(stuckContactWaitMs, chaseWaitMs);
});

test("a new job with no intro asks to send the intro", () => {
  const card = view({ status: "New Work Order", hasTenantPhone: true, bookingAllowed: true });
  assert.equal(card.action?.label, "Send intro email");
  assert.equal(card.action?.href, `/jobs/job/${jobId}/intro?business=emoro`);
  assert.deepEqual(card.items.map((item) => [item.id, item.state]), [
    ["intro", "next"],
    ["sms", "later"],
    ["book", "later"],
  ]);
  assert.equal(card.items.some((item) => item.id === "depart"), false);
});

test("after the intro the next step is the booking text for that contact", () => {
  const card = view({
    status: "New Work Order",
    introStatus: "sent",
    introAt: "2026-12-10T01:00:00.000Z",
    hasTenantPhone: true,
    bookingAllowed: true,
    smsOpened: false,
    tenant: "Siavash",
    tenantCount: 1,
  });
  assert.equal(card.action?.label, "Text tenant to book");
  assert.equal(card.action?.href, "/sms/choose?who=Siavash");
  assert.equal(card.items.find((item) => item.id === "intro")?.state, "done");
  assert.equal(card.items.find((item) => item.id === "intro")?.when, "2026-12-10T01:00:00.000Z");
  assert.equal(card.items.find((item) => item.id === "sms")?.state, "next");
  assert.equal(card.items.find((item) => item.id === "sms")?.button, "Text tenant to book");
  const group = view({
    status: "New Work Order",
    introStatus: "sent",
    hasTenantPhone: true,
    bookingAllowed: true,
    tenant: "Siavash, Marzia",
    tenantCount: 2,
  });
  assert.equal(group.action?.label, "Text tenants to book (group SMS)");
});

test("an in progress job asks to depart until a visit has Departed At, and a real job books in Notion", () => {
  const working = view({ status: "In Progress", hasTenantPhone: true, bookingAllowed: true, scheduled: "2026-12-12T01:00:00.000Z", introStatus: "sent", smsOpened: true });
  assert.equal(working.action?.label, "Depart");
  assert.equal(working.action?.href, `/jobs/depart?job=${jobId}&business=emoro`);
  assert.equal(working.items.find((item) => item.id === "depart")?.state, "next");
  assert.equal(working.items.find((item) => item.id === "depart")?.href, `/jobs/depart?job=${jobId}&business=emoro`);
  const departed = view({
    status: "In Progress",
    hasTenantPhone: true,
    bookingAllowed: true,
    scheduled: "2026-12-12T01:00:00.000Z",
    introStatus: "sent",
    smsOpened: true,
    visitDepartedAt: "2026-12-12T01:15:00.000Z",
  });
  assert.equal(departed.items.find((item) => item.id === "depart")?.state, "done");
  assert.equal(departed.items.find((item) => item.id === "depart")?.href, `/jobs/depart?job=${jobId}&business=emoro`);
  assert.equal(departed.action?.label, "Leave");
  assert.equal(working.items.find((item) => item.id === "intro")?.state, "done");
  const jumped = view({ status: "In Progress", hasTenantPhone: true, bookingAllowed: true });
  assert.equal(jumped.action?.label, "Review booking");
  assert.equal(jumped.items.find((item) => item.id === "intro")?.state, "later");
  assert.equal(jumped.items.find((item) => item.id === "intro")?.when, "");
  assert.equal(jumped.items.find((item) => item.id === "depart")?.state, "later");
  assert.equal(jumped.items.find((item) => item.id === "leave")?.state, "later");
  const skippedIntro = view({ status: "New Work Order", introStatus: "skipped", introSkippedAt: "2026-12-12T08:30:00.000Z", hasTenantPhone: true });
  assert.equal(skippedIntro.items.find((item) => item.id === "intro")?.state, "skipped");
  assert.notEqual(skippedIntro.action?.id, "intro");
  const real = view({ status: "New Work Order", introStatus: "skipped", smsOpened: true, bookingAllowed: false }, false);
  assert.equal(real.action?.label, "Book a time");
  assert.equal(real.action?.href, `/jobs/schedule?job=${jobId}&business=emoro`);
  assert.equal(real.items.find((item) => item.id === "book")?.href, `/jobs/schedule?job=${jobId}&business=emoro`);
  assert.equal((real.action?.href ?? "").includes("notion.so"), false);
});

test("a sent quote is marked, and there is no text button without a mobile", () => {
  const quote = view({ status: "Quoting", introStatus: "sent", smsOpened: true, quoteState: "sent", bookingAllowed: true });
  assert.equal(quote.action?.label, "Book a time");
  assert.equal(quote.items.find((item) => item.id === "quote")?.href, "");
  assert.equal((quote.action?.href ?? "").includes("/quote"), false);
  const nophone = view({ status: "New Work Order", introStatus: "sent", hasTenantPhone: false, bookingAllowed: true });
  assert.equal(nophone.items.some((item) => item.id === "sms"), false);
  assert.equal(nophone.action?.label, "Book a time");
});

test("to do keeps a new job, a job after the intro, and a chase with no booking", () => {
  const now = new Date("2026-12-10T02:00:00.000Z");
  const jobs: TodoJob[] = [
    { jobId: "old-new", business: "emoro", address: "1 Old St", tenant: "Sam", status: "New Work Order", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
    { jobId: "fresh", business: "emoro", address: "Unit 2/17 Calvin Cr, Doncaster East", tenant: "Siavash Jafari", status: "New Work Order", createdAt: "2026-12-10T01:30:00.000Z", hasTenantPhone: true },
    { jobId: "after-intro", business: "emoro", address: "9 Hill Ct", tenant: "Marzia", tenantCount: 1, status: "New Work Order", createdAt: "2026-12-02T00:00:00.000Z", introStatus: "sent", smsOpened: false, hasTenantPhone: true },
    { jobId: "chase", business: "emoro", address: "4 Chase St", tenant: "Alex", status: "Contacting Tenant 0", createdAt: "2026-12-08T00:00:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "quiet", business: "emoro", address: "8 Quiet St", tenant: "Jo", status: "Contacting Tenant 0", createdAt: "2026-12-10T00:30:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "done", business: "emoro", address: "2 Done St", tenant: "Pat", status: "Complete", createdAt: "2026-12-01T00:00:00.000Z", completionEmailed: true, invoiceState: "paid", invoiceReady: true },
    { jobId: "working", business: "emoro", address: "3 Work St", tenant: "Lee", status: "In Progress", createdAt: "2026-12-10T01:00:00.000Z", hasTenantPhone: true, scheduled: "2026-12-10T05:00:00.000Z", introStatus: "sent", smsOpened: true },
    { jobId: "left", business: "emoro", address: "9 Para St, Balwyn", tenant: "Barry", status: "In Progress", createdAt: "2026-12-01T00:00:00.000Z", openDeparture: true, scheduled: "2026-12-10T00:00:00.000Z", introStatus: "sent", smsOpened: true },
    { jobId: "late", business: "emoro", address: "6 Late St", tenant: "Kim", status: "Scheduled", createdAt: "2026-12-01T00:00:00.000Z", scheduled: "2026-12-10T00:30:00.000Z", introStatus: "sent", smsOpened: true },
    { jobId: "closed-left", business: "emoro", address: "2 Closed St", tenant: "Pat", status: "Cancelled", createdAt: "2026-12-01T00:00:00.000Z", openDeparture: true },
  ];
  const rows = jobsToDo(jobs, (job) => jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: "group", bookingAllowed: true }), now);
  assert.deepEqual(rows.map((row) => row.jobId), ["fresh", "working", "quiet", "chase", "after-intro", "old-new", "left", "late"]);
  assert.equal(rows.find((row) => row.jobId === "left")?.label, "Leave · 完工");
  assert.equal(rows.find((row) => row.jobId === "left")?.href, "/jobs/leave?job=left&business=emoro");
  assert.equal(rows.find((row) => row.jobId === "late")?.label, "记出发 / 完工");
  assert.equal(rows.find((row) => row.jobId === "late")?.href, "/jobs/job/late?business=emoro");
  assert.equal(rows.some((row) => row.jobId === "closed-left"), false);
  assert.equal(rows.find((row) => row.jobId === "fresh")?.label, "Send intro email");
  assert.equal(rows.find((row) => row.jobId === "after-intro")?.label, "Text tenant to book");
  assert.equal(rows.find((row) => row.jobId === "working")?.label, "Depart");
  assert.equal(rows.find((row) => row.jobId === "fresh")?.href, "/jobs/job/fresh?business=emoro");
  assert.equal(rows.some((row) => row.jobId === "done"), false);
});

test("to do leaves out invoicing, including Invoicing final, and keeps new and contacting jobs", () => {
  const now = new Date("2026-12-10T02:00:00.000Z");
  const jobs: TodoJob[] = [
    { jobId: "fresh", business: "emoro", address: "120 Backup Test St, Testville", tenant: "", status: "New Work Order", createdAt: "2026-12-10T01:30:00.000Z", hasTenantPhone: true },
    { jobId: "chase", business: "emoro", address: "4 Chase St", tenant: "Alex", status: "Contacting Tenant 0", createdAt: "2026-12-08T00:00:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "final-old", business: "emoro", address: "63 Rocklea Rd, Bulleen", tenant: "Naomi Jaensch", status: "Invoicing (final)", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
    { jobId: "final-recent", business: "emporo", address: "60 Leeds St, Doncaster East", tenant: "Har Tan To Gunarto", status: "Invoicing (final)", createdAt: "2026-12-10T01:00:00.000Z", hasTenantPhone: true },
    { jobId: "deposit", business: "emoro", address: "1 Deposit St", tenant: "Sam", status: "Invoicing (deposit)", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
    { jobId: "stage", business: "emoro", address: "2 Stage St", tenant: "Lee", status: "Invoicing (Stage 1)", createdAt: "2026-12-10T01:10:00.000Z", introStatus: "sent", hasTenantPhone: true },
    { jobId: "received", business: "emoro", address: "3 Paid St", tenant: "Jo", status: "Invoicing (final)_received", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
    { jobId: "finished", business: "emoro", address: "4 Finish St", tenant: "Pat", status: "Mark as Job Finish", createdAt: "2026-12-10T01:20:00.000Z", hasTenantPhone: true },
    { jobId: "complete-recent", business: "emoro", address: "5 Done St", tenant: "Kim", status: "Complete", createdAt: "2026-12-10T01:25:00.000Z", completionEmailed: true, invoiceState: "paid" },
    { jobId: "aftercare", business: "emoro", address: "6 After St", tenant: "Mia", status: "Aftercare (Contacting Tenant)", createdAt: "2026-12-08T00:00:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
  ];
  const rows = jobsToDo(jobs, (job) => jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: "group", bookingAllowed: true }), now);
  assert.deepEqual(rows.map((row) => row.jobId), ["fresh", "chase", "aftercare"]);
  assert.equal(rows.find((row) => row.jobId === "fresh")?.label, "Send intro email");
  assert.equal(rows.find((row) => row.jobId === "fresh")?.stage, "New");
  assert.equal(rows.some((row) => row.stage === "Invoicing · final"), false);
  assert.equal(rows.some((row) => /invoic/i.test(row.stage)), false);
  assert.equal(jobs.find((job) => job.jobId === "final-old")?.status, "Invoicing (final)");
});

test("to do keeps older In Progress jobs that still need Depart or Leave", () => {
  const now = new Date("2026-12-10T02:00:00.000Z");
  const jobs: TodoJob[] = [
    { jobId: "fresh", business: "emoro", address: "120 Backup Test St, Testville", tenant: "", status: "New Work Order", createdAt: "2026-12-10T01:30:00.000Z", hasTenantPhone: true },
    { jobId: "working-old", business: "emoro", address: "3 Work St", tenant: "Lee", status: "In Progress", createdAt: "2026-12-01T00:00:00.000Z", scheduled: "2026-12-12", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "working-today", business: "emoro", address: "7 Site St", tenant: "Ana", status: "In Progress (Scheduled)", createdAt: "2026-12-02T00:00:00.000Z", scheduled: "2026-12-10", introStatus: "sent", smsOpened: true, departedAt: "2026-12-10T00:30:00.000Z", hasTenantPhone: true },
    { jobId: "return", business: "emporo", address: "8 Return St", tenant: "Bo", status: "Return Visit", createdAt: "2026-12-03T00:00:00.000Z", scheduled: "2026-12-11", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "left-done", business: "emoro", address: "9 Left St", tenant: "Pat", status: "In Progress", createdAt: "2026-12-01T00:00:00.000Z", scheduled: "2026-12-09", introStatus: "sent", smsOpened: true, completedAt: "2026-12-09T04:00:00.000Z", hasTenantPhone: true },
    { jobId: "final", business: "emoro", address: "63 Rocklea Rd, Bulleen", tenant: "Naomi Jaensch", status: "Invoicing (final)", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
  ];
  const rows = jobsToDo(jobs, (job) => jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: "group", bookingAllowed: true }), now);
  assert.deepEqual(rows.map((row) => row.jobId), ["fresh", "return", "working-today", "working-old"]);
  assert.equal(rows.find((row) => row.jobId === "working-old")?.label, "Depart");
  assert.equal(rows.find((row) => row.jobId === "working-old")?.stage, "Work");
  assert.equal(rows.find((row) => row.jobId === "working-today")?.label, "Leave");
  assert.equal(rows.find((row) => row.jobId === "return")?.label, "Depart");
  assert.equal(rows.some((row) => row.jobId === "left-done"), false);
  assert.equal(rows.some((row) => row.jobId === "final"), false);
});

test("Book a time stays on the Jobs schedule page, including when native booking is gated", () => {
  const gated = jobStepLinks({ jobId, business: "emoro", smsHref: "/sms", bookingAllowed: false });
  assert.equal(gated.book, `/jobs/schedule?job=${jobId}&business=emoro`);
  const card = jobNextView({
    status: "Contacting Tenant 1",
    introStatus: "sent",
    smsOpenedAt: "2026-12-10T01:20:00.000Z",
    hasTenantPhone: true,
    bookingAllowed: false,
    chaseStep: 1,
  }, gated);
  assert.equal(card.items.find((item) => item.id === "book")?.label, "Book a time");
  assert.equal(card.items.find((item) => item.id === "book")?.href, `/jobs/schedule?job=${jobId}&business=emoro`);
  assert.equal(card.action?.label, "Review contact & booking");
  assert.equal((card.items.find((item) => item.id === "book")?.href ?? "").includes("notion.so"), false);
  const onSchedule = schedulePageNextView(card);
  assert.equal(onSchedule.items.find((item) => item.id === "book")?.href, "#job-booking");
  assert.equal(onSchedule.action, null);
  const schedule = readFileSync(new URL("../src/components/jobs/schedule-screen.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/jobs/booking-panel.tsx", import.meta.url), "utf8");
  const next = readFileSync(new URL("../src/components/jobs/next-step-card.tsx", import.meta.url), "utf8");
  assert.match(schedule, /schedulePageNextView/);
  assert.match(schedule, /<NextStepCard\n          schedule/);
  assert.equal(schedule.includes("💬 短信"), false);
  assert.match(panel, /id="job-booking"/);
  assert.match(next, /item\.href\.startsWith\("#"\)/);
});

test("a skipped departure uses the depart status, and leave then finishes the job", () => {
  assert.equal(statusAfterSkippedDepart("New Work Order"), "In Progress");
  assert.equal(statusAfterSkippedDepart("Scheduled"), departNextStatus(1, "Scheduled", "repair"));
  assert.equal(statusAfterSkippedDepart("Quoting"), "Quoting");
  assert.equal(leaveJobStatus(statusAfterSkippedDepart("Scheduled"), "complete"), "Mark as Job Finish");
  assert.equal(leaveJobStatus(statusAfterSkippedDepart("In Progress"), "complete"), "Mark as Job Finish");
  assert.equal(leaveJobStatus("In Progress", "return"), "");
  const skipped = view({ status: "In Progress", departSkippedAt: "2026-12-14T01:00:00.000Z", scheduled: "2026-12-14T00:00:00.000Z", introStatus: "sent", smsOpened: true });
  assert.equal(skipped.items.find((item) => item.id === "depart")?.state, "skipped");
  assert.equal(skippedStepLabel("depart"), "已跳过出发");
  assert.deepEqual(deskStepLines({ status: "Mark as Job Finish", departSkippedAt: "2026-12-14T01:00:00.000Z", completedAt: "2026-12-14T03:00:00.000Z", scheduled: "2026-12-14T00:00:00.000Z", introStatus: "sent", smsOpened: true }), ["✓ Intro email", "✓ Book a time", "已跳过出发", "✓ Leave", "Completion email"]);
  const skippedDepart = deskStepItems({ status: "Mark as Job Finish", departSkippedAt: "2026-12-14T01:00:00.000Z", completedAt: "2026-12-14T03:00:00.000Z", scheduled: "2026-12-14T00:00:00.000Z", introStatus: "sent", smsOpened: true }, jobStepLinks({ jobId, business: "emoro" }));
  assert.equal(skippedDepart.find((step) => step.id === "depart")?.skipped, true);
  assert.equal(skippedDepart.find((step) => step.id === "depart")?.href, `/jobs/depart?job=${jobId}&business=emoro`);
  const handSet = deskStepLines({ status: "Mark as Job Finish", scheduled: "2026-12-10T06:00:00.000Z", introStatus: "sent", introAt: "2026-12-10T04:53:00.000Z" });
  assert.equal(handSet.includes("✓ Intro email"), true);
  assert.equal(handSet.includes("✓ Book a time"), true);
  assert.equal(handSet.some((line) => line.includes("2026-12-10")), false);
  assert.equal(handSet.includes("Depart"), true);
  assert.equal(handSet.includes("Leave"), true);
  assert.equal(handSet.some((line) => line.startsWith("✓ Depart") || line.startsWith("✓ Leave")), false);
  const recordedLeave = view({ status: "Mark as Job Finish", scheduled: "2026-12-10T06:00:00.000Z", introStatus: "sent", smsOpened: true, completedAt: "2026-12-10T08:00:00.000Z" });
  assert.equal(recordedLeave.items.find((item) => item.id === "depart")?.state, "later");
  assert.equal(recordedLeave.action, null);
  assert.equal(recordedLeave.items.find((item) => item.id === "leave")?.state, "done");
  const recordedDepart = view({ status: "Mark as Job Finish", openDeparture: true, scheduled: "2026-12-10T06:00:00.000Z", introStatus: "sent", smsOpened: true, visitDepartedAt: "2026-12-10T07:00:00.000Z" });
  assert.equal(recordedDepart.items.find((item) => item.id === "depart")?.state, "done");
  assert.equal(recordedDepart.items.find((item) => item.id === "leave")?.state, "next");
  const unbooked = deskStepLines({ status: "In Progress", departSkippedAt: "2026-12-14T01:00:00.000Z", visitDepartedAt: "2026-12-14T01:00:00.000Z", introStatus: "sent", smsOpened: true });
  assert.equal(unbooked.includes("已跳过出发"), true);
  assert.equal(unbooked.includes("Book a time"), true);
  assert.equal(unbooked.some((line) => line.startsWith("✓ Book a time")), false);
  assert.equal(deskStepLines({ status: "In Progress", bookSkippedAt: "2026-12-14T00:30:00.000Z", introStatus: "sent", smsOpened: true }).includes("已跳过预约时间"), true);
  const skippedBook = deskStepItems({ status: "In Progress", bookSkippedAt: "2026-12-14T00:30:00.000Z", introStatus: "sent", smsOpened: true }, jobStepLinks({ jobId, business: "emoro" }));
  assert.equal(skippedBook.find((step) => step.id === "book")?.href, `/jobs/schedule?job=${jobId}&business=emoro`);
  assert.equal(deskStepLines({ status: "Scheduled", introStatus: "sent", smsOpened: true }).includes("✓ Book a time"), true);
  const quoting = deskStepLines({ status: "Quoting", introStatus: "sent", smsOpened: true, quoteState: "sent", bookingAllowed: true });
  assert.equal(quoting.includes("Quote"), false);
  assert.equal(quoting.includes("First booking text"), false);
  assert.equal(quoting.includes("Tax Invoice"), false);
  assert.equal(deskStepLines({ status: "Mark as Job Finish", completedAt: "2026-12-14T03:00:00.000Z", completionEmailed: true, scheduled: "2026-12-14T00:00:00.000Z", introStatus: "sent" }).includes("✓ Completion email"), true);
  const open = findMissedSteps([{ id: "job", business: "emoro", address: "9 Para St", status: "In Progress", scheduledDate: "2026-12-01", since: "2026-12-01", completedDate: "", hasInvoice: false, invoiceIssueDate: "", invoicePaid: false, latestVisitDate: "2026-12-01", visitRecorded: false }], "2026-12-14");
  assert.equal(open[0]?.kind, "leave");
  const closed = findMissedSteps([{ id: "job", business: "emoro", address: "9 Para St", status: "In Progress", scheduledDate: "2026-12-01", since: "2026-12-01", completedDate: "", hasInvoice: false, invoiceIssueDate: "", invoicePaid: false, latestVisitDate: "2026-12-01", visitRecorded: true }], "2026-12-14");
  assert.equal(closed.length, 0);
});

test("depart ticks today's visit, or the latest visit when none is today", () => {
  const now = new Date("2026-12-12T01:00:00.000Z");
  assert.equal(departTickAt([
    { number: 1, departedAt: "2026-12-10T01:00:00.000Z", on: "" },
    { number: 2, departedAt: "", on: "2026-12-12" },
  ], now), "");
  assert.equal(departTickAt([
    { number: 1, departedAt: "2026-12-10T01:00:00.000Z", on: "" },
    { number: 2, departedAt: "2026-12-12T00:30:00.000Z", on: "" },
  ], now), "2026-12-12T00:30:00.000Z");
  assert.equal(departTickAt([
    { number: 1, departedAt: "", on: "" },
    { number: 3, departedAt: "2026-12-01T02:00:00.000Z", on: "" },
  ], now), "2026-12-01T02:00:00.000Z");
  const card = readFileSync(new URL("../src/components/jobs/next-step-card.tsx", import.meta.url), "utf8");
  assert.match(card, /item\.id === "depart"/);
  assert.match(card, /<a href=\{item\.href\}/);
  const form = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  assert.equal(form.includes(clearNewJobLabel()), false);
  assert.match(form, /clearNewJobLabel\(\)/);
  assert.match(form, /clearStoredNewJobDraft\(\)/);
  assert.match(form, /setBusiness\("emoro"\)/);
  assert.match(form, /setScreenshotsCleared\(false\)/);
});

test("direct and owner jobs show the customer, and the booking text matches the contact count", () => {
  assert.equal(jobContactLine({ tenant: "", customer: "Alex Owner", contactParty: "landlord" }), "Owner direct · Alex Owner");
  assert.equal(jobContactLine({ tenant: "", customer: "Sam Direct" }), "Sam Direct");
  assert.equal(jobContactLine({ tenant: "Shona Buttrey" }), "Shona Buttrey");
  assert.equal(jobContactLine({ tenant: "", vacant: true }), "Vacant");
  assert.equal(jobContactLine({ tenant: "", customer: "" }), "No tenant");
  assert.equal(bookingSmsButton({ contactParty: "landlord", tenantCount: 1 }), "Text owner to book");
  assert.equal(bookingSmsButton({ customer: "Sam Direct", tenantCount: 0 }), "Text customer to book");
  assert.equal(bookingSmsButton({ tenant: "Marzia", tenantCount: 1 }), "Text tenant to book");
  assert.equal(bookingSmsButton({ tenant: "Siavash, Marzia", tenantCount: 2 }), "Text tenants to book (group SMS)");
  assert.equal(bookingSmsButton({ vacant: true }), "Text PM for keys");

  const now = new Date("2026-12-10T02:00:00.000Z");
  const jobs: TodoJob[] = [
    { jobId: "springfield", business: "emoro", address: "2/451 Springfield road mitcham", tenant: "", customer: "Alex Owner", contactParty: "landlord", status: "Quoting (Scheduled)", createdAt: "2026-12-10T01:00:00.000Z", introStatus: "skipped", hasTenantPhone: true, hasTenantEmail: false, scheduled: "2026-12-12T01:00:00.000Z" },
    { jobId: "backup", business: "emoro", address: "120 Backup Test St, Testville", tenant: "", customer: "Sam Direct", status: "New Work Order", createdAt: "2026-12-10T01:30:00.000Z", introStatus: "skipped", hasTenantPhone: true, hasTenantEmail: false, tenantCount: 0 },
    { jobId: "burke", business: "emoro", address: "Unit 304/434-436 Burke Rd, Camberwell", tenant: "", customer: "Casey Owner", contactParty: "landlord", status: "Contacting Tenant 0", createdAt: "2026-12-10T01:20:00.000Z", introStatus: "skipped", hasTenantPhone: true, hasTenantEmail: false, tenantCount: 1 },
    { jobId: "pair", business: "emoro", address: "9 Pair St", tenant: "Siavash, Marzia", tenantCount: 2, status: "New Work Order", createdAt: "2026-12-10T01:10:00.000Z", introStatus: "sent", smsOpened: false, hasTenantPhone: true },
    { jobId: "keys", business: "emoro", address: "2 Key St", tenant: "", vacant: true, status: "Job Key Appointing", createdAt: "2026-12-10T01:05:00.000Z", hasTenantPhone: true },
  ];
  const rows = jobsToDo(jobs, (job) => jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: "group", bookingAllowed: true }), now);
  assert.equal(rows.find((row) => row.jobId === "springfield")?.tenant, "Owner direct · Alex Owner");
  assert.equal(rows.find((row) => row.jobId === "springfield")?.stage, "Quote · Scheduled");
  assert.notEqual(rows.find((row) => row.jobId === "springfield")?.label, "Text tenants to book (group SMS)");
  assert.notEqual(rows.find((row) => row.jobId === "springfield")?.label, "Text owner to book");
  assert.notEqual(rows.find((row) => row.jobId === "springfield")?.label, "Text customer to book");
  assert.equal(rows.find((row) => row.jobId === "backup")?.tenant, "Sam Direct");
  assert.equal(rows.find((row) => row.jobId === "backup")?.label, "Text customer to book");
  assert.equal(rows.find((row) => row.jobId === "burke")?.tenant, "Owner direct · Casey Owner");
  assert.equal(rows.find((row) => row.jobId === "burke")?.label, "Text owner to book");
  assert.equal(rows.find((row) => row.jobId === "pair")?.label, "Text tenants to book (group SMS)");
  assert.equal(rows.find((row) => row.jobId === "keys")?.tenant, "Vacant");
  assert.equal(rows.find((row) => row.jobId === "keys")?.label, "Text PM for keys");

  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../src/components/jobs/schedule-screen.tsx", import.meta.url), "utf8");
  const card = readFileSync(new URL("../src/components/jobs/next-step-card.tsx", import.meta.url), "utf8");
  assert.match(home, /jobContactLine/);
  assert.equal(home.includes('tenant || "No tenant"'), false);
  assert.match(schedule, /jobContactLine/);
  assert.match(card, /item\.button \|\| item\.label/);
  assert.equal(card.includes("Text tenants to book"), false);
});

test("an own-database job opens the mapped Notion page, or the platform page before backup", () => {
  assert.equal(
    jobNotionHref({
      jobId: "1cabe1cd-39e0-475a-880c-22de0128d77f",
      business: "emoro",
      native: true,
      notionPageId: "43c91037-f9ca-816b-a7f1-d64dd546d191",
    }),
    "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191",
  );
  assert.equal(
    jobNotionHref({ jobId: "1cabe1cd-39e0-475a-880c-22de0128d77f", business: "emoro", native: true }),
    "/jobs/job/1cabe1cd-39e0-475a-880c-22de0128d77f?business=emoro",
  );
  assert.equal(
    jobStepLinks({
      jobId: "1cabe1cd-39e0-475a-880c-22de0128d77f",
      business: "emoro",
      bookingAllowed: false,
      native: true,
      notionPageId: "43c91037-f9ca-816b-a7f1-d64dd546d191",
    }).notion,
    "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191",
  );
  assert.equal(
    jobNotionHref({ jobId: "43c91037f9ca816ba7f1d64dd546d191", business: "emoro" }),
    "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191",
  );
});

test("an earlier native job keeps its own Notion link", () => {
  const earlier = [
    "43291037f9ca812aa160c198413b3d74",
    "43291037f9ca8146aa68ef37a84bf4ee",
    "43a91037f9ca81928429fbca32317ce3",
  ];
  for (const jobId of earlier) {
    assert.equal(
      jobNotionHref({ jobId, business: "emoro", native: true }),
      `https://www.notion.so/${jobId}`,
    );
    assert.equal(
      jobStepLinks({ jobId, business: "emoro", bookingAllowed: false, native: true }).notion,
      `https://www.notion.so/${jobId}`,
    );
  }
  assert.equal(
    jobNotionHref({
      jobId: "1cabe1cd-39e0-475a-880c-22de0128d77f",
      business: "emoro",
      native: true,
      notionPageId: "43c91037-f9ca-816b-a7f1-d64dd546d191",
    }),
    "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191",
  );
});

test("advanced contact status suggests review, not a duplicate initial message, without inventing history", () => {
  for (const status of ["Contacting Tenant 1", "Contacting Tenant 2", "Contacting Tenant 3 Cc PM", "Contacting Tenant (Waiting)", "Time Confirming"]) {
    const facts = {status, hasTenantPhone:true, hasTenantEmail:true, smsOpened:true};
    const card = view(facts);
    assert.equal(card.action?.label, "Review contact & booking");
    assert.equal(card.action?.href, links.book);
    assert.equal(card.items.find(item=>item.id==="intro")?.state,"later");
    assert.equal(card.items.find(item=>item.id==="intro")?.when,"");
    assert.equal(card.items.find(item=>item.id==="intro")?.skippable,false);
    assert.equal(card.items.find(item=>item.id==="sms")?.state,"done");
    const opened = schedulePageNextView(card);
    assert.equal(opened.action,null);
    assert.match(opened.notice??"",/Missing history/);
  }
  const newJob=view({status:"Contacting Tenant 0",hasTenantEmail:true,hasTenantPhone:true});
  assert.equal(newJob.action?.id,"intro");
  const vacant=view({status:"Job Key Appointing",vacant:true,hasTenantPhone:true});
  assert.equal(vacant.action?.label,"Text PM for keys");
});

test("waiting jobs do not suggest departure from an old appointment; an explicitly open visit still offers Leave", () => {
  const now=new Date("2026-12-10T02:00:00Z");
  const job:TodoJob={jobId:"fixture-waiting",business:"emoro",address:"Fictional property",tenant:"Fixture",
    createdAt:"2026-12-09T00:00:00Z",status:"In Progress (Waiting)",scheduled:"2026-12-10T00:30:00Z",introStatus:"sent",smsOpened:true};
  const card=view(job);
  assert.equal(card.action,null);
  assert.match(card.notice??"",/Review work progress/);
  assert.equal(card.items.find(item=>item.id==="depart")?.state,"later");
  assert.equal(jobsToDo([job],()=>links,now)[0]?.label,"Review work progress");
  const visit={...job,openDeparture:true,departedAt:"2026-12-10T01:00:00Z"};
  assert.equal(view(visit).action?.id,"leave");
  assert.equal(jobsToDo([visit],()=>links,now)[0]?.label,"Leave · 完工");
});

test("open visit evidence for a specific work order reads once and rejects wrong or ambiguous brand",async()=>{
  const {readVerifiedOpenDeparture}=await import("@/lib/jobs-app/open-departure");
  const own={job_id:jobId,business:"emoro",departed_at:"2026-12-10T01:00:00Z",title:"Fixture",address:"Fictional",result_text:""};
  const run=async(rows:typeof own[],expected:boolean)=>{
    let count=0;
    const query=(async (sql:string,params:unknown[])=>{
      count++;
      assert.match(sql,/^SELECT/);
      assert.match(sql,/NOT EXISTS/);
      assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER)\b/i);
      assert.deepEqual(params,[jobId]);
      return rows;
    }) as import("@/lib/jobs/queries").Query;
    assert.equal(await readVerifiedOpenDeparture(query,jobId,"emoro"),expected);
    assert.equal(count,1);
  };
  await run([own],true);
  await run([],false);
  await run([{...own,business:"emporo"}],false);
  await run([own,{...own,business:"emporo"}],false);
  await run([{...own,job_id:"b".repeat(32)}],false);
  await run([{...own,result_text:JSON.stringify({business:"emporo"})}],false);
  const reverse=async()=>[{...own,business:"emporo",result_text:JSON.stringify({business:"emoro"})}];
  assert.equal(await readVerifiedOpenDeparture(reverse as import("@/lib/jobs/queries").Query,jobId,"emporo"),false);
});
