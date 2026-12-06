import type { ProposedJobType } from "@/lib/platform/billing/taxonomy";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordHits(text: string, keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return false;
  if (needle.includes(" ")) return text.includes(needle);
  return new RegExp(`\\b${escapeRegExp(needle)}\\b`, "i").test(text);
}

/** First match by sort order. No network and no model. */
export function classifyJobType(text: string, taxonomy: readonly ProposedJobType[]): { jobTypeId: string | null; matched: string[] } {
  const hay = text.toLowerCase();
  const ordered = [...taxonomy].sort((left, right) => left.sort - right.sort);
  for (const type of ordered) {
    const matched = type.keywords.filter((keyword) => keywordHits(hay, keyword));
    if (matched.length > 0) return { jobTypeId: type.id, matched };
  }
  return { jobTypeId: null, matched: [] };
}
