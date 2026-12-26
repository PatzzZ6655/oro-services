import assert from "node:assert/strict";
import test from "node:test";
import {
  agencyCompanyName,
  buildIntelligenceDraft,
  draftUsesNumberedList,
  formatDraftWorkItems,
  tenantGreetingName,
} from "@/lib/platform/workbench/intelligence/drafts";
import { evaluateJobRules } from "@/lib/platform/workbench/intelligence/rules";
import { sampleWorkbenchCalendar, sampleWorkbenchEvidence, sampleWorkbenchJobs } from "@/lib/platform/workbench/sample";

const jobs = sampleWorkbenchJobs();
const now = "2026-12-26T02:15:00.000Z";

test("drafts use tenant first name only and agency company name only", () => {
  const job = jobs.find((row) => row.jobId === "job-emporo-booked-claim");
  assert.ok(job);
  assert.equal(tenantGreetingName(job), "Gareth");
  assert.equal(agencyCompanyName("Barry Plant - Jane Gao", job), "Barry Plant");

  const rules = evaluateJobRules({
    job: { ...job, status: "Contacting Tenant 1" },
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: [],
    dataStale: false,
    now,
  });
  const draft = buildIntelligenceDraft({
    job: { ...job, status: "Contacting Tenant 1" },
    rules,
    agencyName: "Barry Plant - Jane Gao",
    workItems: ["Replace the mixer tap"],
  });
  assert.ok(draft);
  assert.equal(draft.kind, "sms_draft");
  assert.equal(draft.sends, false);
  assert.equal(draft.manualTap, true);
  assert.match(draft.body, /Hi Gareth,/);
  assert.equal(draft.body.includes("Boyle"), false);
  assert.equal(draft.body.includes("Jane Gao"), false);
  assert.match(draft.body, /Barry Plant/);
});

test("a single work item has no marker and multiple items use bullets, never 1, 2, 3", () => {
  assert.equal(formatDraftWorkItems(["Replace the mixer tap"]), "Replace the mixer tap");
  const many = formatDraftWorkItems(["Replace the mixer tap", " reseal the sink "]);
  assert.equal(many, "• Replace the mixer tap\n• reseal the sink");
  assert.equal(draftUsesNumberedList(many), false);
  assert.equal(draftUsesNumberedList("1. Replace the mixer tap\n2. Reseal the sink"), true);

  const job = jobs.find((row) => row.jobId === "job-emoro-quote");
  assert.ok(job);
  const rules = evaluateJobRules({
    job,
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: sampleWorkbenchCalendar(),
    dataStale: false,
    now,
  });
  const draft = buildIntelligenceDraft({
    job,
    rules,
    agencyName: "Jellis Craig - Sam Lee",
    workItems: ["1. Repair the leak", "2. Replace the washer"],
  });
  assert.ok(draft);
  assert.equal(draft.kind, "email_draft");
  assert.match(draft.body, /• Repair the leak/);
  assert.match(draft.body, /• Replace the washer/);
  assert.equal(draftUsesNumberedList(draft.body), false);
  assert.equal(draft.body.includes("Sam Lee"), false);
  assert.match(draft.body, /Jellis Craig/);
});

test("tenant SMS stays soft and does not contradict an unverified booking", () => {
  const job = jobs.find((row) => row.jobId === "job-emporo-booked-claim");
  assert.ok(job);
  const contacting = { ...job, status: "Contacting Tenant 1" };
  const rules = evaluateJobRules({
    job: contacting,
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: [],
    dataStale: false,
    now,
  });
  const draft = buildIntelligenceDraft({ job: contacting, rules, agencyName: "Nelson Alexander - Priya Shah" });
  assert.ok(draft);
  assert.equal(draft.kind, "sms_draft");
  assert.match(draft.body, /confirm a time that suits you|Just checking|following up/i);
  assert.doesNotMatch(draft.body, /you are booked|confirmed booking|see you tomorrow/i);
  assert.equal(draft.body.includes("Priya Shah"), false);
});
