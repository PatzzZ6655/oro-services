import { deskMainOf } from "@/lib/jobs-app/desk-list";
import type { ApprovalPreconditionResult } from "@/lib/platform/workbench/intelligence/types";
import type { JobCoreRecord, WorkbenchReviewItem } from "@/lib/platform/workbench/types";

export type ApprovalJobState = Pick<JobCoreRecord, "jobId" | "status"> & {
  draftVersion?: number;
};

function closedOrCancelled(status: string): boolean {
  const main = deskMainOf(status);
  if (main === "complete" || main === "closed") return true;
  return /^(complete|closed|cancelled|canceled|refund|bad debt|combined)$/i.test(status.trim()) || /cancel/i.test(status);
}

/**
 * Pre-approval and idempotency guard. Preview / dry-run only.
 * Stale evidence, a closed job, a version mismatch, or a reused key always blocks.
 */
export function checkApprovalPreconditions(
  reviewItem: WorkbenchReviewItem,
  currentJobState: ApprovalJobState | null,
  currentEvidenceSnapshotHash: string,
  executedIdempotencyKeys: readonly string[],
): ApprovalPreconditionResult {
  const reasons: string[] = [];
  const currentVersion = currentJobState?.draftVersion;
  if (typeof currentVersion === "number" && currentVersion !== reviewItem.draftVersion) {
    reasons.push("Blocked: draft version mismatch");
  }
  if (reviewItem.evidenceSnapshotHash.trim() !== currentEvidenceSnapshotHash.trim()) {
    reasons.push("Blocked: newer reply / calendar change");
  }
  if (!currentJobState || closedOrCancelled(currentJobState.status)) {
    reasons.push("Blocked: job closed");
  }
  const executed = new Set(executedIdempotencyKeys.map((key) => key.trim()).filter(Boolean));
  if (executed.has(reviewItem.idempotencyKey.trim()) || reviewItem.status === "executed") {
    reasons.push("Blocked: duplicate key");
  }
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true };
}

export function preconditionLabel(result: ApprovalPreconditionResult): string {
  if (result.ok) return "Ready for preview approval";
  return result.reasons[0] ?? "Blocked";
}

export function reviewStateSequence(): readonly ["pending", "approved", "executed", "failed", "dismissed"] {
  return ["pending", "approved", "executed", "failed", "dismissed"];
}
