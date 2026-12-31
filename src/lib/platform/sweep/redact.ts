const sensitiveKindPattern =
  /\b(passport|driver'?s?\s*licen[cs]e|medicare|tfn|tax\s*file(?:\s*number)?|smsf|bank\s*statement|payroll|tax\s*id|abn|account\s*number|bsb)\b/i;

const passportNumberPattern = /(?<![A-Z0-9])[A-Z]{1,2}\d{7,8}(?!\d)/gi;
const medicarePattern = /(?<!\d)\d{4}\s?\d{5}\s?\d{1,2}(?!\d)/g;
const tfnPattern = /(?<!\d)\d{3}\s?\d{3}\s?\d{2,3}(?!\d)/g;
const bsbPattern = /(?<!\d)\d{3}\s?\d{3}(?!\d)/g;
const accountPattern = /\b(?:account(?:\s*(?:no|number|#))?|acct)[:\s#-]*\d{5,12}\b/gi;
const longDigitPattern = /(?<!\d)\d{6,}(?!\d)/g;
const labelledIdPattern =
  /\b(?:passport|licen[cs]e|medicare|tfn|tax\s*file|member|policy|customer)\s*(?:no|number|#|id)?[:\s#-]*[A-Z0-9-]{5,}\b/gi;

export function normalizeSweepText(text: string): string {
  return text.normalize("NFKC").replace(/[_-]+/g, " ");
}

export function isSensitiveDocument(text: string): boolean {
  return sensitiveKindPattern.test(normalizeSweepText(text)) || containsRawIdentifier(text);
}

export function redactSensitiveText(value: string): string {
  return normalizeSweepText(value)
    .replace(labelledIdPattern, "[redacted-id]")
    .replace(accountPattern, "account [redacted]")
    .replace(passportNumberPattern, "[redacted-id]")
    .replace(medicarePattern, "[redacted-id]")
    .replace(tfnPattern, "[redacted-id]")
    .replace(bsbPattern, "[redacted-bsb]")
    .replace(longDigitPattern, "[redacted-id]")
    .replace(/\s+/g, " ")
    .trim();
}

export function containsRawIdentifier(value: string): boolean {
  const normalized = normalizeSweepText(value);
  return /(?<!\d)\d{6,}(?!\d)/.test(normalized)
    || /(?<!\d)\d{3}\s\d{3}(?:\s\d{2,3})?(?!\d)/.test(normalized)
    || /(?<!\d)\d{4}\s\d{5}\s?\d{1,2}(?!\d)/.test(normalized)
    || /(?<![A-Z0-9])[A-Z]{1,2}\d{7,8}(?!\d)/i.test(normalized);
}

export function redactedEvidenceSummary(parts: {
  kind: string;
  destinationLabel: string;
  folderPath: string;
  extra?: string;
}): string {
  const summary = [
    parts.kind,
    `Suggested ${parts.destinationLabel}`,
    parts.folderPath,
    parts.extra ?? "",
    "Identifiers redacted.",
  ]
    .filter(Boolean)
    .join(". ");
  return redactSensitiveText(summary);
}
