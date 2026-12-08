import assert from "node:assert/strict";
import test from "node:test";

import { findMissedSteps, invoiceIsOpen, leaveStatusSkipped, missedStepDryRun, missedStepText, missedStepThresholds, type MissedJob } from "@/lib/platform/aftercare/monitor";
import { mergeFinishedJobs } from "@/lib/platform/aftercare/run";
import { runMissedSteps } from "@/lib/platform/aftercare/run";
import { aftercareFileName, aftercareQuoteBlocked, aftercareReplacements, copyAftercareQuote, nativeAftercareAllowed, aftercareDraftFolder, aftercareTemplateId } from "@/lib/platform/drive/aftercare-quote";
import type { Query } from "@/lib/jobs/queries";

const today = "2026-12-09";

const sampleJobs: MissedJob[] = [
  {
    id: "42f91037-f9ca-8100-a6aa-d3485b787543",
    business: "emoro",
    address: "99 Native Test St, Testville",
    status: "Contacting Tenant 1",
    scheduledDate: "",
    since: "2026-12-05",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  },
  {
    id: "job-leave",
    business: "emoro",
    address: "12 Visit St",
    status: "In Progress",
    scheduledDate: "2026-12-08",
    since: "2026-12-01",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  },
  {
    id: "job-invoice",
    business: "emporo",
    address: "4 Finish St",
    status: "Mark as Job Finish",
    scheduledDate: "2026-12-01",
    since: "2026-11-01",
    completedDate: "2026-12-06",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  },
  {
    id: "job-unpaid",
    business: "emoro",
    address: "8 Owing St",
    status: "Invoicing (final)",
    scheduledDate: "",
    since: "2026-10-01",
    completedDate: "2026-10-02",
    hasInvoice: true,
    invoiceIssueDate: "2026-10-20",
    invoicePaid: false,
  },
];

test("aftercare copy stays off unless the flag is on and the phone is the test mobile", () => {
  assert.equal(nativeAftercareAllowed({}, ["0430016655"]), false);
  assert.equal(nativeAftercareAllowed({ PLATFORM_NATIVE_AFTERCARE: "1" }, ["0412345678"]), false);
  assert.equal(nativeAftercareAllowed({ PLATFORM_NATIVE_AFTERCARE: "1" }, ["0430016655"]), true);
  assert.equal(aftercareQuoteBlocked("EMB_Q_0064"), true);
  assert.equal(aftercareQuoteBlocked("TEST_Q_S002"), true);
});

test("the aftercare copy uses Make's template, folder, name, and tokens", async () => {
  assert.equal(
    aftercareFileName("TEST_Q_S007", "99 Native Test St, Testville", "2026-12-09"),
    "TEST_Q_S007_99 Native Test St, Testville_2026-12-09_Emoro Building",
  );
  const pairs = aftercareReplacements({ customer: "TEST Agency", address: "99 Native Test St", quoteId: "TEST_Q_S007", issueDate: "2026-12-09" });
  assert.deepEqual(pairs.map((pair) => pair.oldText), ["client_name", "property_address", "quote_number", "quote_date"]);
  const calls: { url: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ id: "copy-1", name: "copied" }), { status: 200 });
  };
  const copied = await copyAftercareQuote({ token: "access", name: aftercareFileName("TEST_Q_S007", "99 Native Test St", "2026-12-09"), fetchImpl });
  assert.equal(copied.id, "copy-1");
  assert.match(calls[0].url, new RegExp(`/files/${aftercareTemplateId}/copy`));
  const body = JSON.parse(calls[0].body) as { parents: string[] };
  assert.deepEqual(body.parents, [aftercareDraftFolder]);
});

test("each stuck job gets one two-line silent alert, and a dry run does not send", async () => {
  const alerts = findMissedSteps(sampleJobs, today);
  assert.deepEqual(alerts.map((alert) => alert.kind), ["booking", "leave", "invoice", "unpaid"]);
  for (const alert of alerts) assert.equal(alert.text.split("\n").length, 2);
  assert.match(alerts[0].text, /📞 <b>No booking<\/b>/);
  assert.match(alerts[0].text, /99 Native Test St, Testville/);
  assert.equal(alerts[0].days, 4);
  assert.deepEqual(missedStepThresholds, { contactingNoBookingDays: 3, inProgressNoLeaveDays: 1, finishedNoInvoiceDays: 2, invoiceUnpaidDays: 45 });
  const dry = missedStepDryRun(sampleJobs, today);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.alerts.length, 4);
  const sent: string[] = [];
  const result = await runMissedSteps({
    query: (async () => sampleRows()) as Query,
    today,
    dryRun: true,
    env: {},
    send: async (alert) => {
      sent.push(alert.jobId);
      return true;
    },
  });
  assert.equal(result.sent, 0);
  assert.deepEqual(sent, []);
  assert.equal(result.alerts[0]?.text, missedStepText("booking", "99 Native Test St, Testville", 4));
});

test("paid status, bad debt, waiting, and a recorded latest visit are not alerts", () => {
  const today = "2026-12-09";
  const base = { business: "emoro" as const, scheduledDate: "", since: "2026-10-01", completedDate: "", hasInvoice: true, invoicePaid: false };
  const alerts = findMissedSteps([
    { ...base, id: "morello", address: "59 Morello Cir, Templestowe", status: "Invoicing (final)", invoiceIssueDate: "2026-06-11", invoiceStatus: "Paid (Final)" },
    { ...base, id: "bad-emoro", address: "Bad debt Emoro", status: "Invoicing (final)", invoiceIssueDate: "2026-08-10", invoiceStatus: "Bad Debt" },
    { ...base, id: "bad-emporo", address: "Bad debt Emporo", status: "Invoicing (final)", invoiceIssueDate: "2026-10-15", invoiceStatus: "Bad Debt" },
    { ...base, id: "waiting", address: "Waiting St", status: "In Progress (Waiting)", scheduledDate: "2026-12-01", latestVisitDate: "2026-12-01", hasInvoice: false, invoiceIssueDate: "" },
    { ...base, id: "variation", address: "Variation St", status: "Variation 1", scheduledDate: "2026-12-01", latestVisitDate: "2026-12-01", hasInvoice: false, invoiceIssueDate: "" },
    { ...base, id: "left", address: "Left St", status: "In Progress", scheduledDate: "2026-11-01", latestVisitDate: "2026-12-08", visitRecorded: true, hasInvoice: false, invoiceIssueDate: "" },
    { ...base, id: "open-visit", address: "Open St", status: "In Progress", scheduledDate: "2026-11-01", latestVisitDate: "2026-12-08", visitRecorded: false, hasInvoice: false, invoiceIssueDate: "" },
  ], today);
  assert.deepEqual(alerts.map((alert) => alert.jobId), ["open-visit"]);
  assert.equal(invoiceIsOpen("Paid (Final)", ""), false);
  assert.equal(invoiceIsOpen("Bad Debt", ""), false);
  assert.equal(invoiceIsOpen("Overdue", ""), true);
  assert.equal(leaveStatusSkipped("In Progress (Waiting)"), true);
  assert.equal(leaveStatusSkipped("Variation 2"), true);
});

test("finished test jobs are read from Notion when the copy is behind", () => {
  const copy: MissedJob[] = [{
    id: "42f91037-f9ca-8133-a29b-c8b10e7d8856",
    business: "emoro",
    address: "98 Native Intro St, Testville",
    status: "In Progress",
    scheduledDate: "2026-12-07",
    since: "2026-12-07",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  }];
  const notion: MissedJob[] = [
    { ...copy[0], status: "Mark as Job Finish", completedDate: "2026-12-07" },
    {
      id: "42f91037-f9ca-81c4-b7ec-ffc20a70a4aa",
      business: "emoro",
      address: "Test_ 97 Native Complete St, Testville",
      status: "Mark as Job Finish",
      scheduledDate: "",
      since: "",
      completedDate: "2026-12-07",
      hasInvoice: false,
      invoiceIssueDate: "",
      invoicePaid: false,
    },
  ];
  const alerts = findMissedSteps(mergeFinishedJobs(copy, notion), "2026-12-09");
  assert.deepEqual(alerts.map((alert) => [alert.kind, alert.days]), [["invoice", 2], ["invoice", 2]]);
});

function sampleRows() {
  return [{
    id: "42f91037-f9ca-8100-a6aa-d3485b787543",
    business: "emoro",
    address: "99 Native Test St, Testville",
    status: "Contacting Tenant 1",
    scheduled_at: "",
    completed_at: "",
    created_at: "2026-12-05",
    has_invoice: false,
    issue_date: "",
    paid: false,
  }];
}
