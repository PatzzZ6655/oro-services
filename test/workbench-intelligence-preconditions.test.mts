import assert from "node:assert/strict";
import test from "node:test";
import { checkApprovalPreconditions } from "@/lib/platform/workbench/intelligence/preconditions";
import { buildReviewItem } from "@/lib/platform/workbench/review";

const item = buildReviewItem({
  jobId: "job-1",
  business: "emoro",
  kind: "email_draft",
  title: "Draft",
  summary: "Preview",
  evidenceSource: "intelligence",
  evidenceSnapshotHash: "hash-aaa",
  createdAt: "2026-12-26T02:00:00.000Z",
});

test("preconditions pass when version, hash, job, and idempotency key are current", () => {
  const result = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "In Progress", draftVersion: 1 },
    "hash-aaa",
    [],
  );
  assert.deepEqual(result, { ok: true });
});

test("stale evidence snapshot hash blocks approval after a newer reply or calendar change", () => {
  const result = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "In Progress", draftVersion: 1 },
    "hash-bbb",
    [],
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasons.some((reason) => /newer reply|calendar change/.test(reason)), true);
});

test("draft version mismatch, closed job, and duplicate idempotency key are blocked", () => {
  const version = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "In Progress", draftVersion: 2 },
    "hash-aaa",
    [],
  );
  assert.equal(version.ok, false);
  if (!version.ok) assert.equal(version.reasons.some((reason) => /draft version/.test(reason)), true);

  const closed = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "Complete", draftVersion: 1 },
    "hash-aaa",
    [],
  );
  assert.equal(closed.ok, false);
  if (!closed.ok) assert.equal(closed.reasons.some((reason) => /job closed/.test(reason)), true);

  const cancelled = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "Cancelled", draftVersion: 1 },
    "hash-aaa",
    [],
  );
  assert.equal(cancelled.ok, false);

  const duplicate = checkApprovalPreconditions(
    item,
    { jobId: "job-1", status: "In Progress", draftVersion: 1 },
    "hash-aaa",
    [item.idempotencyKey],
  );
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.reasons.some((reason) => /duplicate key/.test(reason)), true);
});
