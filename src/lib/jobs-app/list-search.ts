import { expandStreetTypeWords } from "@/lib/sms-address";

const unitWord = "(?:unit|uni|apartment|apt|flat|shop|suite|u)";
const unitNumber = "\\d+[a-z]?";

/** Rewrite unit spellings to n/number, so "Unit 2 17", "U2 17", and "2 / 17" share "2/17". */
export function rewriteUnitSpellings(value: string): string {
  return value
    .replace(new RegExp(`\\b${unitWord}\\s*(${unitNumber})\\s*[/,]\\s*(${unitNumber})\\b`, "gi"), "$1/$2")
    .replace(new RegExp(`\\b${unitWord}\\s*(${unitNumber})\\s+(${unitNumber})\\b`, "gi"), "$1/$2")
    .replace(new RegExp(`(${unitNumber})\\s*/\\s*(${unitNumber})`, "gi"), "$1/$2");
}

/** Lowercase address text with unit spellings and street types written one way. */
export function normalizeAddressSearch(value: string): string {
  return expandStreetTypeWords(rewriteUnitSpellings(value.toLowerCase().replace(/\./g, " ")))
    .replace(/[^a-z0-9/]+/g, " ")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Keep the current case-insensitive substring match, then also match unit spellings
 * and street-type abbreviations. "Calvin Road" still does not match "Calvin Cr".
 */
export function listSearchMatches(value: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = value.toLowerCase();
  if (haystack.includes(needle)) return true;
  const normalizedNeedle = normalizeAddressSearch(needle);
  if (!normalizedNeedle) return false;
  return normalizeAddressSearch(haystack).includes(normalizedNeedle);
}
