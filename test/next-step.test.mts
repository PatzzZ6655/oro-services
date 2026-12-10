import assert from "node:assert/strict";
import test from "node:test";
import { chaseWaitMs } from "@/lib/job-status/chase";
import {
  jobNextView,
  jobStepLinks,
  jobsToDo,
  stuckContactWaitMs,
  type JobStepFacts,
  type TodoJob,
} from "@/lib/jobs-app/next-step";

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

test("after the intro the next step is the group booking text", () => {
  const card = view({
    status: "New Work Order",
    introStatus: "sent",
    introAt: "2026-12-10T01:00:00.000Z",
    hasTenantPhone: true,
    bookingAllowed: true,
    smsOpened: false,
  });
  assert.equal(card.action?.label, "Text tenants to book (group SMS)");
  assert.equal(card.action?.href, "/sms/choose?who=Siavash");
  assert.equal(card.items.find((item) => item.id === "intro")?.state, "done");
  assert.equal(card.items.find((item) => item.id === "intro")?.when, "2026-12-10T01:00:00.000Z");
  assert.equal(card.items.find((item) => item.id === "sms")?.state, "next");
});

test("an in progress job asks to leave, and a real job books in Notion", () => {
  const working = view({ status: "In Progress", hasTenantPhone: true, bookingAllowed: true });
  assert.equal(working.action?.label, "Leave");
  assert.equal(working.action?.href, `/jobs/leave?job=${jobId}`);
  assert.equal(working.items.find((item) => item.id === "depart")?.state, "done");
  assert.equal(working.items.find((item) => item.id === "intro")?.state, "done");
  const real = view({ status: "New Work Order", introStatus: "skipped", smsOpened: true, bookingAllowed: false }, false);
  assert.equal(real.action?.label, "Book the time in Notion");
  assert.equal(real.action?.href, `https://www.notion.so/${jobId}`);
});

test("a sent quote is marked, and there is no text button without a mobile", () => {
  const quote = view({ status: "Quoting", introStatus: "sent", smsOpened: true, quoteState: "sent", bookingAllowed: true });
  assert.equal(quote.action?.label, "Mark quote");
  assert.match(quote.action?.href ?? "", /\/quote\?business=emoro$/);
  const nophone = view({ status: "New Work Order", introStatus: "sent", hasTenantPhone: false, bookingAllowed: true });
  assert.equal(nophone.items.some((item) => item.id === "sms"), false);
  assert.equal(nophone.action?.label, "Book a time");
});

test("to do keeps a new job, a job after the intro, and a chase with no booking", () => {
  const now = new Date("2026-12-10T02:00:00.000Z");
  const jobs: TodoJob[] = [
    { jobId: "old-new", business: "emoro", address: "1 Old St", tenant: "Sam", status: "New Work Order", createdAt: "2026-12-01T00:00:00.000Z", hasTenantPhone: true },
    { jobId: "fresh", business: "emoro", address: "Unit 2/17 Calvin Cr, Doncaster East", tenant: "Siavash Jafari", status: "New Work Order", createdAt: "2026-12-10T01:30:00.000Z", hasTenantPhone: true },
    { jobId: "after-intro", business: "emoro", address: "9 Hill Ct", tenant: "Marzia", status: "New Work Order", createdAt: "2026-12-02T00:00:00.000Z", introStatus: "sent", smsOpened: false, hasTenantPhone: true },
    { jobId: "chase", business: "emoro", address: "4 Chase St", tenant: "Alex", status: "Contacting Tenant 0", createdAt: "2026-12-08T00:00:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "quiet", business: "emoro", address: "8 Quiet St", tenant: "Jo", status: "Contacting Tenant 0", createdAt: "2026-12-10T00:30:00.000Z", introStatus: "sent", smsOpened: true, hasTenantPhone: true },
    { jobId: "done", business: "emoro", address: "2 Done St", tenant: "Pat", status: "Complete", createdAt: "2026-12-01T00:00:00.000Z", completionEmailed: true, invoiceState: "paid", invoiceReady: true },
    { jobId: "working", business: "emoro", address: "3 Work St", tenant: "Lee", status: "In Progress", createdAt: "2026-12-10T01:00:00.000Z", hasTenantPhone: true },
  ];
  const rows = jobsToDo(jobs, (job) => jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: "group", bookingAllowed: true }), now);
  assert.deepEqual(rows.map((row) => row.jobId), ["fresh", "working", "quiet", "chase", "after-intro", "old-new"]);
  assert.equal(rows.find((row) => row.jobId === "fresh")?.label, "Send intro email");
  assert.equal(rows.find((row) => row.jobId === "after-intro")?.label, "Text tenants to book (group SMS)");
  assert.equal(rows.find((row) => row.jobId === "working")?.label, "Leave");
  assert.equal(rows.find((row) => row.jobId === "fresh")?.href, "/jobs/job/fresh?business=emoro");
  assert.equal(rows.some((row) => row.jobId === "done"), false);
});
