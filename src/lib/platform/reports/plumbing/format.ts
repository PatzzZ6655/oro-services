import { smsAgencyName } from "@/lib/sms-reply-tenants";

/**
 * Agency is named by company only.
 * "Barry Plant - Jane Gao" becomes "Barry Plant". A PM person's name is never kept.
 */
export function reportAgencyCompanyName(value: string): string {
  return smsAgencyName(value);
}

/** Split a findings block into discrete items. Blank lines are ignored. */
export function splitFindingItems(value: string): string[] {
  return value
    .split(/\r?\n+/)
    .map((line) => line.replace(/^\s*(?:[•\-*]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
}

/**
 * A single finding has no bullet or number marker.
 * Multiple items use "• " and never 1, 2, 3 numbering.
 */
export function formatReportItems(items: readonly string[]): string {
  const cleaned = items.map((item) => item.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  if (cleaned.length === 1) return cleaned[0] ?? "";
  return cleaned.map((item) => `• ${item}`).join("\n");
}

export function formatFindingBlock(value: string): string {
  return formatReportItems(splitFindingItems(value));
}

export function containsNumberedListMarker(value: string): boolean {
  return /(?:^|\n)\s*\d+[.)]\s+/.test(value);
}
