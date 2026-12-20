const screenshotNote = /(?:\s|<br\s*\/?>)*created by oro jobs from a screenshot(?:\s*[-–—:.]?\s*please verify)?\.?/gi;

/** Hide the screenshot source note. Stored job descriptions stay unchanged. */
export function withoutScreenshotNote(text: string): string {
  return text
    .replace(screenshotNote, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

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
  return withoutScreenshotNote(description)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !isInternalWorkLine(line))
    .join("\n");
}

function stripWorkMarker(line: string): string {
  return line.replace(/^(?:\d+\s*[.)]\s+|\d+\s+-\s+|[-•*]\s+)/, "").trim();
}

/** One item has no marker. Several items use a bullet. Numbering is removed. */
export function workListLines(description: string): string[] {
  const lines = tenantWorkDescription(description)
    .split(/\n+/)
    .map(stripWorkMarker)
    .filter(Boolean);
  if (lines.length <= 1) return lines;
  return lines.map((line) => `• ${line}`);
}

export function formatWorkList(description: string): string {
  return workListLines(description).join("\n");
}
