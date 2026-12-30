import type { CalendarReconcile } from "./reconcile";

export function calendarReconcileHealth(report: CalendarReconcile | null) {
  if (!report) return { ok: false, status: "unavailable" as const };
  const planned = report.wouldCreate + report.wouldUpdate + report.wouldClaim;
  const finished = report.created + report.updated + report.claimed;
  const storageFailures = report.notionFailures.length;
  const failed = report.failedWrites;
  const skipped = report.skippedWrites;
  const incomplete = report.writeEnabled
    && (failed > 0 || skipped > 0 || storageFailures > 0 || finished !== planned);
  const status = incomplete ? "incomplete" : report.dryRun ? "preview" : !report.writeEnabled ? "disabled" : "complete";
  return { ok: !incomplete, status, planned, finished, failed, skipped, storageFailures,
    historicalHolds: report.historicalHolds ?? 0 };
}
