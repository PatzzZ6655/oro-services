const sensitiveKindPattern =
  /\b(passport|driver'?s?\s*licen[cs]e|medicare|tfn|tax\s*file(?:\s*number)?|smsf|bank\s*statement|payroll|tax\s*id|abn|account\s*number|bsb)\b/i;

const passportNumberPattern = /\b[A-Z]{1,2}\d{7,8}\b/g;
const medicarePattern = /\b\d{4}\s?\d{5}\s?\d{1,2}\b/g;
const tfnPattern = /\b\d{3}\s?\d{3}\s?\d{2,3}\b/g;
const bsbPattern = /\b\d{3}-?\d{3}\b/g;
const accountPattern = /\b(?:account(?:\s*(?:no|number|#))?|acct)[:\s#-]*\d{5,12}\b/gi;
const longDigitPattern = /\b\d{6,12}\b/g;
const labelledIdPattern =
  /\b(?:passport|licen[cs]e|medicare|tfn|tax\s*file|member|policy|customer)\s*(?:no|number|#|id)?[:\s#-]*[A-Z0-9-]{5,}\b/gi;

export function isSensitiveDocument(text: string): boolean {
  return sensitiveKindPattern.test(text);
}

export function redactSensitiveText(value: string): string {
  return value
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
  return (
    /\b\d{3}-?\d{3}\b/.test(value)
    || /\b\d{6,12}\b/.test(value)
    || /\b[A-Z]{1,2}\d{7,8}\b/.test(value)
  );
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
