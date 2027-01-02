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

const spaceLikePattern = /[^\S\u0020]/u;
const splitSensitivePattern =
  /passport|driver'?s?licen[cs]e|medicare|taxfile(?:number)?|smsf|bankstatement|payroll|taxid|accountnumber/i;
const splitShortIdentifierPattern =
  /(?:^|[^a-z0-9])(?:t[\s\p{Z}._-]+f[\s\p{Z}._-]+n|b[\s\p{Z}._-]+s[\s\p{Z}._-]+b|a[\s\p{Z}._-]+b[\s\p{Z}._-]+n)(?:[^a-z0-9]|$)/iu;

export function normalizeSweepText(text: string): string {
  return text.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/[_-]+/g, " ");
}

export function compactSweepName(text: string): string {
  return text.normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/[\s\p{Z}\p{P}_-]+/gu, "")
    .toLowerCase();
}

export function hasDisallowedArchiveSeparator(text: string): boolean {
  return /\p{Default_Ignorable_Code_Point}/u.test(text) || spaceLikePattern.test(text);
}

export function isSensitiveDocument(text: string): boolean {
  return sensitiveKindPattern.test(normalizeSweepText(text))
    || containsRawIdentifier(text)
    || splitSensitivePattern.test(compactSweepName(text))
    || splitShortIdentifierPattern.test(text.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, ""));
}

export function archiveFilenameAllowed(text: string): boolean {
  return typeof text === "string" && text.length > 0 && text.length <= 180 && text === text.trim()
    && !/[\\/\u0000-\u001f\u007f]/.test(text) && !/^\.{1,2}$/.test(text)
    && !hasDisallowedArchiveSeparator(text) && !containsRawIdentifier(text);
}

export function archiveNamesPermitted(sourceFilename: string, targetFilename: string, sensitive: boolean): boolean {
  if (!archiveFilenameAllowed(sourceFilename) || !archiveFilenameAllowed(targetFilename) || typeof sensitive !== "boolean") return false;
  const sourceSensitive = isSensitiveDocument(sourceFilename);
  const targetSensitive = isSensitiveDocument(targetFilename);
  if ((sourceSensitive || targetSensitive) && sensitive !== true) return false;
  if (sourceSensitive && !targetSensitive) return false;
  return true;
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
