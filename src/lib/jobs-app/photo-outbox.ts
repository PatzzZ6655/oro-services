import type { PhotoBook, PhotoIssue } from "@/lib/jobs-app/photo-book";
import type { Business } from "@/lib/jobs-app/types";

export type PendingPhotoMeta = {
  key: string;
  clientId: string;
  business: Business;
  jobId: string;
  title: string;
  level: string;
  area: string;
  issueId: string;
  angleId: string;
  side: "before" | "after";
  taken: string;
  createdAt: number;
};

export function photoOutboxKey(business: string, jobId: string, issueId: string, angleId: string, side: string): string {
  return `${business}:${jobId}:${issueId}:${angleId}:${side}`;
}

export function photoIsSaved(book: PhotoBook, issueId: string, angleId: string, side: "before" | "after"): boolean {
  const angle = book.issues.find((item) => item.id === issueId)?.angles.find((item) => item.id === angleId);
  if (!angle) return false;
  return side === "before" ? Boolean(angle.beforeId) : Boolean(angle.afterId);
}

export type LocalBeforeRef = {
  issueId: string;
  angleId: string;
  level: string;
  area: string;
};

/** Drive locations that have a Before, plus local Befores the phone has not uploaded yet. */
export function afterLocations(issues: readonly PhotoIssue[], localBefores: readonly LocalBeforeRef[]): { issue: PhotoIssue | null; local: LocalBeforeRef | null }[] {
  const rows: { issue: PhotoIssue | null; local: LocalBeforeRef | null }[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    const local = localBefores.find((item) => item.issueId === issue.id) ?? null;
    if (!issue.angles.some((angle) => angle.beforeId) && !local) continue;
    seen.add(issue.id);
    rows.push({ issue, local });
  }
  for (const local of localBefores) {
    if (seen.has(local.issueId)) continue;
    seen.add(local.issueId);
    rows.push({ issue: null, local });
  }
  return rows;
}
