import type { SampleJob, ScanStatus } from "@/lib/platform-jobs/sample";

/** Platform-only status. Notion is not given this value. */
export const followUpStatus = "需要跟进";

export function shownScan(job: SampleJob, status: string): ScanStatus {
  return status.trim() === followUpStatus ? "follow_up" : job.scan;
}
