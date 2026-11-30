/**
 * Comparison key for a street address. The printed family name is unchanged.
 * Canonical street form is lowercase, with the unit as n/number and the street
 * type spelled in full: "2/16 simpsons road", "34 darwin road", "st kilda road".
 * The type word changes only when it is the last word of the street, so the
 * leading "St" in "St Kilda Rd" stays "st".
 */

const states = new Set(["vic", "nsw", "qld", "sa", "wa", "tas", "nt", "act", "australia"]);

const streetType = new Map<string, string>([
  ["road", "road"], ["rd", "road"],
  ["street", "street"], ["st", "street"],
  ["avenue", "avenue"], ["ave", "avenue"], ["av", "avenue"],
  ["court", "court"], ["ct", "court"],
  ["square", "square"], ["sq", "square"],
  ["drive", "drive"], ["dr", "drive"], ["drv", "drive"],
  ["crescent", "crescent"], ["cres", "crescent"], ["cr", "crescent"],
  ["place", "place"], ["pl", "place"],
  ["parade", "parade"], ["pde", "parade"],
  ["close", "close"], ["cl", "close"],
  ["lane", "lane"], ["ln", "lane"],
  ["grove", "grove"], ["gr", "grove"],
  ["terrace", "terrace"], ["tce", "terrace"],
  ["boulevard", "boulevard"], ["bvd", "boulevard"], ["blvd", "boulevard"],
  ["highway", "highway"], ["hwy", "highway"],
  ["circuit", "circuit"], ["cct", "circuit"],
  ["way", "way"], ["wy", "way"],
  ["esplanade", "esplanade"], ["esp", "esplanade"],
  ["rise", "rise"],
  ["walk", "walk"],
  ["track", "track"],
]);

const unitWord = "unit|uni|apartment|apt|flat|shop|suite|u";
const unitSlash = new RegExp(`^(?:${unitWord})\\s*(\\d+)\\s*[,/]\\s*(\\d+)\\b\\s*`);
const unitSpaced = new RegExp(`^(?:${unitWord})\\s*(\\d+)\\s+(\\d+)\\b\\s*`);
const bareSlash = /^(\d+)\s*\/\s*(\d+)\b\s*/;

export type ParsedAddress = { street: string; suburb: string };

function clean(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u0000-\u001F]+/g, " ")
    .replace(/\./g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTail(value: string): string {
  let text = value.trim();
  for (let pass = 0; pass < 4; pass += 1) {
    const next = text.replace(/(?:,|\s)+\d{4}$/g, "").replace(/(?:,|\s)+(vic|nsw|qld|sa|wa|tas|nt|act|australia)$/g, "").trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

function rewriteUnit(street: string): string {
  const slash = unitSlash.exec(street);
  if (slash) return `${slash[1]}/${slash[2]} ${street.slice(slash[0].length)}`.trim();
  const spaced = unitSpaced.exec(street);
  if (spaced) return `${spaced[1]}/${spaced[2]} ${street.slice(spaced[0].length)}`.trim();
  const bare = bareSlash.exec(street);
  if (bare) return `${bare[1]}/${bare[2]} ${street.slice(bare[0].length)}`.trim();
  return street;
}

function canonicalStreetPart(street: string): string {
  const rewritten = rewriteUnit(street.replace(/,/g, " ").replace(/\s+/g, " ").trim());
  const tokens = rewritten.split(" ").filter(Boolean);
  if (tokens.length === 0) return "";
  const last = tokens[tokens.length - 1] ?? "";
  const type = streetType.get(last);
  if (type) tokens[tokens.length - 1] = type;
  return tokens.join(" ");
}

export function parseAddress(value: string): ParsedAddress {
  const rewritten = rewriteUnit(stripTail(clean(value)));
  if (!rewritten) return { street: "", suburb: "" };
  const comma = rewritten.indexOf(",");
  const streetRaw = (comma === -1 ? rewritten : rewritten.slice(0, comma)).trim();
  const suburbRaw = comma === -1 ? "" : rewritten.slice(comma + 1);
  const suburb = suburbRaw
    .split(/[\s,]+/)
    .filter((word) => word && !states.has(word) && !/^\d{4}$/.test(word))
    .join(" ");
  return { street: canonicalStreetPart(streetRaw), suburb };
}

/** Street identity used to compare addresses. Suburb is not part of this string. */
export function canonicalAddress(value: string): string {
  return parseAddress(value).street;
}

/**
 * Same street. When both sides name a suburb, the suburbs must match too.
 * "34 Darwin Road" still matches "34 Darwin Rd, Boronia VIC 3155".
 * "16 Simpsons Rd" does not match "2/16 Simpsons Rd".
 */
export function addressesMatch(left: string, right: string): boolean {
  const a = parseAddress(left);
  const b = parseAddress(right);
  if (!a.street || a.street !== b.street) return false;
  if (a.suburb && b.suburb && a.suburb !== b.suburb) return false;
  return true;
}
