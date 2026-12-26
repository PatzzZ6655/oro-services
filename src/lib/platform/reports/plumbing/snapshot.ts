import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import type { DualPdfReadyPayload, PlumbingReportPrintable } from "@/lib/platform/reports/plumbing/types";

export function plumbingReportSnapshotHash(
  payload: Omit<DualPdfReadyPayload, "snapshotHash"> | DualPdfReadyPayload,
): string {
  const { snapshotHash: _ignored, ...rest } = payload as DualPdfReadyPayload;
  return sha256Hex(canonicalJson(rest));
}

export function printableSnapshotHash(report: PlumbingReportPrintable): string {
  return sha256Hex(canonicalJson(report));
}
