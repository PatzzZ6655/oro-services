/** One work item has no marker. Several items use a bullet. Numbered lists are not used. */
export function formatQuoteScopeLines(items: readonly string[]): string[] {
  const cleaned = items
    .map((item) => item.replace(/^(?:\d+\s*[.)]\s+|\d+\s+-\s+|[-•*]\s+)/, "").trim())
    .filter(Boolean);
  if (cleaned.length <= 1) return cleaned;
  return cleaned.map((item) => `• ${item}`);
}

export function formatQuoteScopeText(items: readonly string[]): string {
  return formatQuoteScopeLines(items).join("\n");
}
