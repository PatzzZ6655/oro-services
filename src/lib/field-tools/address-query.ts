const FULL_ROAD_TYPES = new Set([
  "STREET",
  "ROAD",
  "AVENUE",
  "DRIVE",
  "COURT",
  "CRESCENT",
  "CLOSE",
  "PLACE",
  "LANE",
  "TERRACE",
  "PARADE",
  "HIGHWAY",
  "BOULEVARD",
  "GROVE",
  "SQUARE",
  "CIRCUIT",
  "WAY",
  "RISE",
  "WALK",
  "ESPLANADE",
  "TRACK",
  "PROMENADE",
  "CONCOURSE",
  "FREEWAY",
  "LANEWAY",
]);

const ROAD_ABBREVIATIONS: Record<string, string> = {
  ST: "STREET",
  STR: "STREET",
  RD: "ROAD",
  AVE: "AVENUE",
  AV: "AVENUE",
  DR: "DRIVE",
  CT: "COURT",
  CRT: "COURT",
  CRES: "CRESCENT",
  CRS: "CRESCENT",
  CR: "CRESCENT",
  CL: "CLOSE",
  PL: "PLACE",
  LN: "LANE",
  TCE: "TERRACE",
  PDE: "PARADE",
  HWY: "HIGHWAY",
  BLVD: "BOULEVARD",
  GR: "GROVE",
  SQ: "SQUARE",
  CCT: "CIRCUIT",
  CIR: "CIRCUIT",
  ESP: "ESPLANADE",
  PROM: "PROMENADE",
};

function tokensOf(part: string): string[] {
  return part
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function isRoadWord(token: string): boolean {
  return FULL_ROAD_TYPES.has(token) || Object.prototype.hasOwnProperty.call(ROAD_ABBREVIATIONS, token);
}

/** Expand the first street-type abbreviation. A leading ST with a later road type stays ST (St Kilda). */
function expandStreet(tokens: string[]): string[] {
  const out = [...tokens];
  for (let index = 0; index < out.length; index += 1) {
    const token = out[index]!;
    if (FULL_ROAD_TYPES.has(token)) break;
    const expanded = ROAD_ABBREVIATIONS[token];
    if (!expanded) continue;
    const laterOtherRoad = out.slice(index + 1).some((item) => item !== "ST" && isRoadWord(item));
    if (token === "ST" && laterOtherRoad) continue;
    out[index] = expanded;
    break;
  }
  return out;
}

function dropPlaceNoise(tokens: string[]): string[] {
  return tokens.filter((token) => token !== "VIC" && token !== "VICTORIA" && token !== "AUSTRALIA" && token !== "AU" && !/^\d{4}$/.test(token));
}

export type ParsedAddress = {
  numRoadAddress: string;
  locality: string;
};

/** House number, expanded street, and suburb. A suburb is required so the Vicmap query can use the indexed fields. */
export function parseAddress(raw: string): ParsedAddress | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120) return null;
  const parts = trimmed
    .split(",")
    .map((part) => tokensOf(part))
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  let street = dropPlaceNoise(expandStreet(parts[0] ?? []));
  let locality = dropPlaceNoise(parts.slice(1).flat());
  if (locality.length === 0) {
    const typeIndex = street.findIndex((token) => FULL_ROAD_TYPES.has(token));
    if (typeIndex < 1 || typeIndex === street.length - 1) return null;
    locality = street.slice(typeIndex + 1);
    street = street.slice(0, typeIndex + 1);
  }
  if (street.length < 2 || locality.length === 0 || !/^\d/.test(street[0] ?? "")) return null;
  return { numRoadAddress: street.join(" "), locality: locality.join(" ") };
}

export function addressWhere(address: ParsedAddress): string {
  const road = address.numRoadAddress.replace(/'/g, "''");
  const locality = address.locality.replace(/'/g, "''");
  return `num_road_address='${road}' AND locality_name='${locality}'`;
}

export function eziEqualsWhere(eziAddress: string): string {
  return `ezi_address='${eziAddress.replace(/'/g, "''")}'`;
}

export function isSafeEzi(value: string): boolean {
  return value.length > 0 && value.length <= 80 && /^[A-Z0-9][A-Z0-9 -]*$/.test(value);
}

export function cleanLocality(value: string): string | null {
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (cleaned.length > 40 || !/^[A-Za-z][A-Za-z '-]*$/.test(cleaned)) return null;
  return cleaned;
}
