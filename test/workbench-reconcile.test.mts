import assert from "node:assert/strict";
import test from "node:test";
import { sampleWorkbenchSnapshot } from "@/lib/platform/workbench/aggregator";
import {
  matchEvidenceToJobs,
  reconcileWorkbenchEvidence,
  resolveDisplayedStatus,
  similarAddress,
  syncHealth,
} from "@/lib/platform/workbench/reconcile";
import { sampleWorkbenchCalendar, sampleWorkbenchCursors, sampleWorkbenchEvidence, sampleWorkbenchJobs } from "@/lib/platform/workbench/sample";
import type { JobCoreRecord, WorkbenchEvidenceEvent } from "@/lib/platform/workbench/types";

const jobs = sampleWorkbenchJobs();

function evidence(patch: Partial<WorkbenchEvidenceEvent> & Pick<WorkbenchEvidenceEvent, "externalId">): WorkbenchEvidenceEvent {
  return {
    source: "gmail",
    threadId: "",
    business: "emoro",
    summary: "Evidence",
    occurredAt: "2026-12-26T01:00:00.000Z",
    ...patch,
  };
}

test("same-address jobs and dual-company similar addresses stay ambiguous and never auto-bind", () => {
  assert.equal(similarAddress("5 Smith St, Collingwood VIC 3066", "5 Smith Street, Collingwood"), true);

  const sameAddress = matchEvidenceToJobs(evidence({
    externalId: "amb-1",
    address: "5 Smith St, Collingwood VIC 3066",
    business: "emoro",
  }), jobs);
  assert.equal(sameAddress.matchStatus, "ambiguous_manual");
  assert.equal(sameAddress.matchedJobId, null);
  assert.equal(sameAddress.candidateJobIds.length >= 2, true);

  const dual: JobCoreRecord[] = [
    {
      jobId: "emoro-1",
      business: "emoro",
      status: "Quoting",
      address: "9 King St, Fitzroy VIC 3065",
      tenantName: "Ann Lee",
      tenantPhone: "0412 000 111",
    },
    {
      jobId: "emporo-1",
      business: "emporo",
      status: "In Progress",
      address: "9 King Street, Fitzroy",
      tenantName: "Ann Lee",
      tenantPhone: "0412 000 111",
    },
  ];
  const dualMatch = matchEvidenceToJobs(evidence({
    externalId: "amb-2",
    business: "emoro",
    address: "9 King St, Fitzroy",
  }), dual);
  assert.equal(dualMatch.matchStatus, "ambiguous_manual");
  assert.equal(dualMatch.matchedJobId, null);
});

test("a unique thread or work order can match when the address is not shared", () => {
  const matched = matchEvidenceToJobs(evidence({
    externalId: "ok-1",
    threadId: "thread-emoro-urgent",
    workOrderNumber: "EMB-1001",
    address: "12 River St, Richmond",
    business: "emoro",
  }), jobs);
  assert.equal(matched.matchStatus, "matched");
  assert.equal(matched.matchedJobId, "job-emoro-urgent");
});

test("manual platform status wins, booked email without calendar is unverified, and stale cursors set dataStale", () => {
  const job = jobs.find((row) => row.jobId === "job-emporo-booked-claim");
  assert.ok(job);
  assert.equal(resolveDisplayedStatus(job, "Scheduled"), "Time Confirming");

  const reconciled = reconcileWorkbenchEvidence({
    jobs,
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: sampleWorkbenchCalendar(),
    cursors: sampleWorkbenchCursors(),
    now: "2026-12-26T02:15:00.000Z",
  });
  assert.equal(reconciled.displayedStatus["job-emporo-booked-claim"], "Time Confirming");
  assert.equal(reconciled.unverifiedJobIds.includes("job-emporo-booked-claim"), true);
  assert.equal(reconciled.reviewItems.some((item) => item.kind === "booking_conflict" && item.conflictWarnings.includes("Booking Unverified")), true);
  assert.equal(reconciled.reviewItems.some((item) => item.kind === "ambiguous_match"), true);
  assert.equal(reconciled.sync.dataStale, true);
  assert.equal(syncHealth(sampleWorkbenchCursors()).bannerZh, "数据过期");

  const snapshot = sampleWorkbenchSnapshot("all", "2026-12-26T02:15:00.000Z");
  assert.equal(snapshot.dataStale, true);
  assert.equal(snapshot.dryRun, true);
  assert.equal(snapshot.liveSend, false);
  assert.equal(snapshot.writesDatabase, false);
  const booked = snapshot.tracker.jobs.find((card) => card.jobId === "job-emporo-booked-claim");
  assert.equal(booked?.bookingBadge, "unverified");
  assert.equal(booked?.status, "Time Confirming");
});

test("instructions inside an email body cannot auto-approve a review item", () => {
  const reconciled = reconcileWorkbenchEvidence({
    jobs,
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: sampleWorkbenchCalendar(),
    cursors: sampleWorkbenchCursors(),
  });
  const blocked = reconciled.reviewItems.find((item) => item.payload.autoApproveBlocked === true);
  assert.ok(blocked);
  assert.equal(blocked.status, "pending");
});
