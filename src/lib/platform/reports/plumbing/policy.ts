import type { PlumbingReportMode, PlumbingReportTrade } from "@/lib/platform/reports/plumbing/types";

export const HANDYMAN_NO_FORMAL_REPORT_NOTICE =
  "Handyman jobs do not require a formal plumbing report unless staff explicitly opts in.";

/**
 * Handyman jobs default to no formal report.
 * Plumbing jobs default to a formal report.
 * Staff must set explicitFormalOverride to produce a formal Handyman report.
 */
export function resolveReportMode(
  trade: PlumbingReportTrade,
  explicitFormalOverride: boolean,
): PlumbingReportMode {
  if (trade === "handyman" && !explicitFormalOverride) return "none";
  return "formal";
}

export function isPlumbingReportTrade(value: unknown): value is PlumbingReportTrade {
  return value === "plumbing" || value === "handyman";
}
