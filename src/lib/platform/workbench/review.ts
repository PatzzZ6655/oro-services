import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import type { Business } from "@/lib/jobs-app/types";
import type {
  WorkbenchReviewItem,
  WorkbenchReviewKind,
  WorkbenchReviewPriority,
  WorkbenchReviewStatus,
} from "@/lib/platform/workbench/types";
import { DEFAULT_ORG_ID } from "@/lib/platform/workbench/types";

export function reviewIdempotencyKey(input: {
  orgId?: string;
  business: Business;
  kind: WorkbenchReviewKind;
  jobId?: string | null;
  evidenceSnapshotHash: string;
  draftVersion: number;
}): string {
  return [
    (input.orgId ?? DEFAULT_ORG_ID).trim().toLowerCase() || DEFAULT_ORG_ID,
    input.business,
    input.kind,
    (input.jobId ?? "").replace(/-/g, "").trim().toLowerCase() || "none",
    input.evidenceSnapshotHash.trim().toLowerCase(),
    String(input.draftVersion),
  ].join(":");
}

export function buildReviewItem(input: {
  jobId: string | null;
  business: Business;
  kind: WorkbenchReviewKind;
  priority?: WorkbenchReviewPriority;
  draftVersion?: number;
  title: string;
  summary: string;
  evidenceSource: string;
  conflictWarnings?: string[];
  evidenceSnapshotHash: string;
  createdAt: string;
  payload?: Record<string, unknown>;
  status?: WorkbenchReviewStatus;
}): WorkbenchReviewItem {
  const draftVersion = input.draftVersion ?? 1;
  const idempotencyKey = reviewIdempotencyKey({
    business: input.business,
    kind: input.kind,
    jobId: input.jobId,
    evidenceSnapshotHash: input.evidenceSnapshotHash,
    draftVersion,
  });
  return {
    id: sha256Hex(idempotencyKey).slice(0, 16),
    jobId: input.jobId,
    business: input.business,
    kind: input.kind,
    priority: input.priority ?? "normal",
    draftVersion,
    evidenceSnapshotHash: input.evidenceSnapshotHash,
    idempotencyKey,
    status: input.status ?? "pending",
    title: input.title,
    summary: input.summary,
    evidenceSource: input.evidenceSource,
    conflictWarnings: input.conflictWarnings ?? [],
    dryRun: true,
    payload: input.payload ?? {},
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

export function uniqueReviewItems(items: readonly WorkbenchReviewItem[]): WorkbenchReviewItem[] {
  const seen = new Set<string>();
  const out: WorkbenchReviewItem[] = [];
  for (const item of items) {
    if (seen.has(item.idempotencyKey)) continue;
    seen.add(item.idempotencyKey);
    out.push(item);
  }
  return out;
}

const allowed: Record<WorkbenchReviewStatus, readonly WorkbenchReviewStatus[]> = {
  pending: ["approved", "dismissed"],
  approved: ["executed", "failed"],
  executed: [],
  failed: [],
  dismissed: [],
};

export function canTransitionReview(from: WorkbenchReviewStatus, to: WorkbenchReviewStatus): boolean {
  return allowed[from].includes(to);
}

/** Preview-only. Approve never executes, and execute stays blocked in Phase 2-1. */
export function simulateReviewAction(
  item: WorkbenchReviewItem,
  action: "approve" | "dismiss" | "execute",
  options: { untrustedInstruction?: string; now?: string } = {},
): { ok: true; item: WorkbenchReviewItem } | { ok: false; reason: string; item: WorkbenchReviewItem } {
  const now = options.now ?? new Date().toISOString();
  if (options.untrustedInstruction && /\b(auto[- ]?approve|approve this|execute now|send immediately)\b/i.test(options.untrustedInstruction)) {
    return { ok: false, reason: "Instructions inside email bodies or attachments cannot approve or execute a review item.", item };
  }
  if (action === "execute") {
    return { ok: false, reason: "Phase 2-1 is dry-run only. Approved is not executed.", item };
  }
  const next: WorkbenchReviewStatus = action === "approve" ? "approved" : "dismissed";
  if (!canTransitionReview(item.status, next)) {
    return { ok: false, reason: `Cannot move a ${item.status} item to ${next}.`, item };
  }
  return {
    ok: true,
    item: { ...item, status: next, updatedAt: now },
  };
}

export function markReviewExecuted(item: WorkbenchReviewItem, now = new Date().toISOString()): WorkbenchReviewItem {
  if (!canTransitionReview(item.status, "executed")) return item;
  return { ...item, status: "executed", updatedAt: now };
}

export function markReviewFailed(item: WorkbenchReviewItem, now = new Date().toISOString()): WorkbenchReviewItem {
  if (!canTransitionReview(item.status, "failed")) return item;
  return { ...item, status: "failed", updatedAt: now };
}

export function sortReviewQueue(items: readonly WorkbenchReviewItem[]): WorkbenchReviewItem[] {
  return [...items].sort((left, right) => {
    if (left.priority !== right.priority) return left.priority === "urgent" ? -1 : 1;
    return right.createdAt.localeCompare(left.createdAt);
  });
}
