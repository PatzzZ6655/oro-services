/** Staff notes that must not be quoted to a tenant. */
export function isInternalWorkLine(line: string): boolean {
  const text = line.replace(/^\d+[.)]\s+/, "").replace(/^[-•*]\s+/, "").trim();
  if (/^created by oro jobs from a screenshot\b/i.test(text)) return true;
  if (/^voucher\b.+\bnot applied\b/i.test(text)) return true;
  if (/^notes:/i.test(text)) return true;
  return false;
}

/** The work list a tenant may see. Internal screenshot and voucher notes are left out. */
export function tenantWorkDescription(description: string): string {
  return description
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !isInternalWorkLine(line))
    .join("\n");
}
