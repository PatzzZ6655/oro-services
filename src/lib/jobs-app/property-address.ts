/**
 * A property address on a work order is the job site.
 * Agency letterhead, footers, and office contact blocks are not the job site.
 */

const knownOffices = [{ agency: "barry plant", street: "518 whitehorse", suburb: "mitcham" }];

const streetType =
  "St|Street|Rd|Road|Dr|Drive|Ave|Avenue|Ct|Court|Pl|Place|Cl|Close|Ln|Lane|Way|Cres|Crescent|Pde|Parade|Tce|Terrace|Blvd|Boulevard|Hwy|Highway";
const stateWord = "VIC|NSW|QLD|SA|WA|TAS|NT|ACT";
const unitPrefix = "(?:(?:Unit|Apt|Apartment|Lot|Shop|Suite)\\s+)?";
const streetNumber = "(?:\\d+[A-Za-z]?\\s*/\\s*)?\\d+[A-Za-z]?";
const streetName = "[A-Za-z][A-Za-z''\\-]*(?:\\s+[A-Za-z][A-Za-z''\\-]*){0,5}";
const suburbName = "[A-Za-z][A-Za-z''\\-]*(?:\\s+[A-Za-z][A-Za-z''\\-]*){0,3}";

function tidy(value: string): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim();
}

function plain(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.…]/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasAbn(value: string): boolean {
  return /\b\d{2}\s?\d{3}\s?\d{3}\s?\d{3}\b/.test(value);
}

function hasPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return /04\d{8}/.test(digits) || /614\d{8}/.test(digits);
}

function agencyWords(agency: string): string[] {
  return plain(agency)
    .split(" ")
    .filter((word) => word.length > 2 && !["pty", "ltd", "limited", "group", "the", "and"].includes(word));
}

function addressPatterns(): RegExp[] {
  return [
    new RegExp(
      `\\b${unitPrefix}${streetNumber}\\s+${streetName}\\s+(?:${streetType})\\b\\.?(?:\\s*,\\s*|\\s+)${suburbName}(?:\\s*,\\s*|\\s+)(?:${stateWord})\\b\\.?(?:\\s*,\\s*|\\s+)\\d{4}\\b`,
      "gi",
    ),
    new RegExp(
      `\\b${unitPrefix}${streetNumber}\\s+${streetName}\\s+(?:${streetType})\\b\\.?\\s*,\\s*${suburbName}\\b`,
      "gi",
    ),
    new RegExp(`\\b${unitPrefix}${streetNumber}\\s+${streetName}\\s+(?:${streetType})\\b\\.?`, "gi"),
  ];
}

function knownOfficeStreet(address: string): boolean {
  const text = plain(address);
  return knownOffices.some((office) => text.includes(office.street));
}

function isKnownOfficeAddress(address: string, agency = ""): boolean {
  const text = plain(address);
  if (!text) return false;
  const agencyText = plain(agency);
  for (const office of knownOffices) {
    if (!text.includes(office.street)) continue;
    if (office.suburb && !text.includes(office.suburb)) continue;
    if (!agencyText || agencyText.includes(office.agency) || office.agency.includes(agencyText)) return true;
  }
  return false;
}

function looksLikeOfficeHeader(address: string, agency: string): boolean {
  if (hasAbn(address) || hasPhone(address)) return true;
  const words = agencyWords(agency);
  const text = plain(address);
  if (words.length >= 2 && words.every((word) => text.includes(word))) return true;
  return isKnownOfficeAddress(address, agency);
}

function officeCandidate(candidate: string, original: string, agency: string): boolean {
  if (isKnownOfficeAddress(candidate, agency)) return true;
  return knownOfficeStreet(candidate) && looksLikeOfficeHeader(original, agency);
}

/** Pull a job-site street address out of mixed screenshot text. */
export function extractAustralianStreetAddress(value: string, agency = ""): string {
  const cleaned = tidy(value);
  if (!cleaned) return "";
  for (const pattern of addressPatterns()) {
    for (const match of cleaned.matchAll(pattern)) {
      const candidate = tidy(match[0] ?? "");
      if (candidate && !officeCandidate(candidate, cleaned, agency)) return candidate;
    }
  }
  return "";
}

export function jobPropertyAddress(address: string, context: { agency?: string } = {}): string {
  const cleaned = tidy(address);
  if (!cleaned) return "";
  const agency = context.agency ?? "";
  const site = extractAustralianStreetAddress(cleaned, agency);
  if (site && looksLikeOfficeHeader(cleaned, agency)) return site;
  if (!site && isAgencyOfficeAddress(cleaned, agency)) return "";
  return cleaned;
}

export function isAgencyOfficeAddress(address: string, agency = ""): boolean {
  const text = plain(address);
  if (!text) return false;
  if (extractAustralianStreetAddress(address, agency)) return false;
  return looksLikeOfficeHeader(address, agency);
}
