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
  "CROSSING",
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

const DIRECTIONS = new Set(["EAST", "WEST", "NORTH", "SOUTH", "UPPER", "LOWER"]);
const UNIT_WORDS = new Set(["UNIT", "FLAT", "APT", "APARTMENT"]);

/** Cr defaults to Crescent. Circuit and Crossing are tried only when Crescent does not match. */
const ROAD_ABBREVIATIONS: Record<string, readonly string[]> = {
  ST: ["STREET"],
  STR: ["STREET"],
  RD: ["ROAD"],
  AVE: ["AVENUE"],
  AV: ["AVENUE"],
  DR: ["DRIVE"],
  CT: ["COURT"],
  CRT: ["COURT"],
  CRES: ["CRESCENT"],
  CRS: ["CRESCENT"],
  CR: ["CRESCENT", "CIRCUIT", "CROSSING"],
  CL: ["CLOSE"],
  PL: ["PLACE"],
  LN: ["LANE"],
  TCE: ["TERRACE"],
  PDE: ["PARADE"],
  HWY: ["HIGHWAY"],
  BLVD: ["BOULEVARD"],
  GR: ["GROVE"],
  SQ: ["SQUARE"],
  CCT: ["CIRCUIT"],
  CIR: ["CIRCUIT"],
  ESP: ["ESPLANADE"],
  PROM: ["PROMENADE"],
};

export type ParsedAddress = {
  unit: string | null;
  houseNumber: string;
  houseSuffix: string | null;
  roadName: string;
  /** Empty when the street type was left off. The first entry is the one to try first. */
  roadTypes: string[];
  locality: string | null;
  /** Set when a default street type is known, so the exact Vicmap road string can be shown. */
  numRoadAddress: string | null;
};

function tokensOf(part: string): string[] {
  return part
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/(\d)\s*\/\s*(\d)/g, "$1/$2")
    .replace(/[^A-Z0-9/-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function dropPlaceNoise(tokens: string[]): string[] {
  return tokens.filter((token) => token !== "VIC" && token !== "VICTORIA" && token !== "AUSTRALIA" && token !== "AU" && !/^\d{4}$/.test(token));
}

function isRoadWord(token: string): boolean {
  return FULL_ROAD_TYPES.has(token) || Object.prototype.hasOwnProperty.call(ROAD_ABBREVIATIONS, token);
}

function typesFor(token: string): readonly string[] | null {
  if (FULL_ROAD_TYPES.has(token)) return [token];
  return ROAD_ABBREVIATIONS[token] ?? null;
}

/**
 * The street type sits after the road name. A leading ST (St Kilda) stays part of the name
 * when another road type follows it.
 */
function findRoadType(tokens: string[]): { index: number; types: readonly string[] } | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const types = typesFor(tokens[index] ?? "");
    if (!types) continue;
    if (index === 0) continue;
    const laterOther = tokens.slice(index + 1).some((token) => token !== "ST" && isRoadWord(token));
    if (tokens[index] === "ST" && laterOther) continue;
    return { index, types };
  }
  return null;
}

function houseOf(token: string): { houseNumber: string; houseSuffix: string | null } | null {
  const match = /^(\d+)([A-Z])?$/.exec(token);
  if (!match) return null;
  return { houseNumber: match[1] ?? "", houseSuffix: match[2] ?? null };
}

function fromTokens(tokens: string[]): { unit: string | null; houseNumber: string; houseSuffix: string | null; rest: string[] } | null {
  const [first, second, third] = tokens;
  if (!first) return null;
  const slash = /^(\d+)\/(\d+)([A-Z])?$/.exec(first);
  if (slash) {
    return { unit: slash[1] ?? null, houseNumber: slash[2] ?? "", houseSuffix: slash[3] ?? null, rest: tokens.slice(1) };
  }
  if (second && third && UNIT_WORDS.has(first)) {
    const unit = houseOf(second);
    const house = houseOf(third);
    if (unit && house) {
      return { unit: unit.houseNumber, houseNumber: house.houseNumber, houseSuffix: house.houseSuffix, rest: tokens.slice(3) };
    }
  }
  const house = houseOf(first);
  if (!house) return null;
  return { unit: null, houseNumber: house.houseNumber, houseSuffix: house.houseSuffix, rest: tokens.slice(1) };
}

function localityFromUntyped(rest: string[]): { roadName: string; locality: string } | null {
  if (rest.length < 2) return null;
  const last = rest[rest.length - 1] ?? "";
  const takeTwo = DIRECTIONS.has(last) && rest.length >= 3;
  const localityTokens = takeTwo ? rest.slice(-2) : rest.slice(-1);
  const roadTokens = rest.slice(0, rest.length - localityTokens.length);
  if (roadTokens.length === 0 || localityTokens.length === 0) return null;
  return { roadName: roadTokens.join(" "), locality: localityTokens.join(" ") };
}

function numRoad(unit: string | null, houseNumber: string, houseSuffix: string | null, roadName: string, roadType: string | null): string | null {
  if (!roadType) return null;
  const number = unit ? `${unit}/${houseNumber}` : `${houseNumber}${houseSuffix ?? ""}`;
  return `${number} ${roadName} ${roadType}`;
}

/** House number, street and suburb, in the shapes a tradie actually types. Postcode is optional. */
export function parseAddress(raw: string): ParsedAddress | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120) return null;
  const parts = trimmed
    .split(",")
    .map((part) => dropPlaceNoise(tokensOf(part)))
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;

  let unitFromComma: string | null = null;
  let street = parts[0] ?? [];
  let localityTokens = parts.slice(1).flat();
  if (parts.length >= 2 && UNIT_WORDS.has(parts[0]?.[0] ?? "") && parts[0]?.length === 2 && houseOf(parts[0]?.[1] ?? "")) {
    unitFromComma = houseOf(parts[0]?.[1] ?? "")?.houseNumber ?? null;
    street = parts[1] ?? [];
    localityTokens = parts.slice(2).flat();
  }

  const taken = fromTokens(street);
  if (!taken || !taken.houseNumber) return null;
  const unit = unitFromComma ?? taken.unit;
  const roadType = findRoadType(taken.rest);
  let roadName = "";
  let roadTypes: string[] = [];
  if (roadType) {
    roadName = taken.rest.slice(0, roadType.index).join(" ");
    roadTypes = [...roadType.types];
    if (localityTokens.length === 0) localityTokens = taken.rest.slice(roadType.index + 1);
  } else if (localityTokens.length === 0) {
    const split = localityFromUntyped(taken.rest);
    if (!split) return null;
    roadName = split.roadName;
    localityTokens = split.locality.split(" ");
  } else {
    roadName = taken.rest.join(" ");
  }
  if (!roadName || localityTokens.length === 0) return null;
  const locality = localityTokens.join(" ");
  return {
    unit,
    houseNumber: taken.houseNumber,
    houseSuffix: taken.houseSuffix,
    roadName,
    roadTypes,
    locality,
    numRoadAddress: numRoad(unit, taken.houseNumber, taken.houseSuffix, roadName, roadTypes[0] ?? null),
  };
}

function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function addressWhere(address: { numRoadAddress: string | null; locality: string | null }): string {
  const road = (address.numRoadAddress ?? "").replace(/'/g, "''");
  const locality = (address.locality ?? "").replace(/'/g, "''");
  return `num_road_address='${road}' AND locality_name='${locality}'`;
}

export function attributeWhere(input: {
  houseNumber: string;
  houseSuffix?: string | null;
  unit?: string | null;
  roadName: string;
  roadType?: string | null;
  roadTypes?: string[];
  localities: string[];
}): string | null {
  if (!/^\d+$/.test(input.houseNumber) || !input.roadName || input.localities.length === 0) return null;
  if (!/^[A-Z0-9 ]+$/.test(input.roadName)) return null;
  const parts = [`house_number_1=${Number(input.houseNumber)}`, `road_name=${sqlText(input.roadName)}`];
  if (input.houseSuffix && /^[A-Z]$/.test(input.houseSuffix)) parts.push(`house_suffix_1=${sqlText(input.houseSuffix)}`);
  if (input.unit && /^\d+$/.test(input.unit)) parts.push(`blg_unit_id_1=${Number(input.unit)}`);
  if (input.roadType) parts.push(`road_type=${sqlText(input.roadType)}`);
  else if (input.roadTypes && input.roadTypes.length > 0) {
    parts.push(`road_type IN (${input.roadTypes.map((type) => sqlText(type)).join(",")})`);
  }
  if (input.localities.length === 1) parts.push(`locality_name=${sqlText(input.localities[0] ?? "")}`);
  else parts.push(`locality_name IN (${input.localities.map((name) => sqlText(name)).join(",")})`);
  return parts.join(" AND ");
}

/** Prefix query for type-ahead. Null until there is a house number, a street stem and a suburb stem. */
export function suggestWhere(raw: string): string | null {
  const parsed = parseAddress(raw);
  if (!parsed?.locality || parsed.locality.length < 3 || parsed.roadName.length < 2) return null;
  if (!/^\d+$/.test(parsed.houseNumber) || !/^[A-Z0-9 ]+$/.test(parsed.roadName)) return null;
  const text = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const parts = [
    `house_number_1=${Number(parsed.houseNumber)}`,
    `road_name LIKE ${text(`${parsed.roadName}%`)}`,
    `locality_name LIKE ${text(`${parsed.locality}%`)}`,
  ];
  if (parsed.houseSuffix && /^[A-Z]$/.test(parsed.houseSuffix)) parts.push(`house_suffix_1=${text(parsed.houseSuffix)}`);
  if (parsed.unit && /^\d+$/.test(parsed.unit)) parts.push(`blg_unit_id_1=${Number(parsed.unit)}`);
  if (parsed.roadTypes.length === 1) parts.push(`road_type=${text(parsed.roadTypes[0] ?? "")}`);
  else if (parsed.roadTypes.length > 1) parts.push(`road_type IN (${parsed.roadTypes.map((type) => text(type)).join(",")})`);
  return parts.join(" AND ");
}

export function eziEqualsWhere(eziAddress: string): string {
  return `ezi_address=${sqlText(eziAddress)}`;
}

export function isSafeEzi(value: string): boolean {
  return value.length > 0 && value.length <= 80 && /^[A-Z0-9][A-Z0-9 /-]*$/.test(value);
}

export function cleanLocality(value: string): string | null {
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (cleaned.length > 40 || !/^[A-Za-z][A-Za-z '-]*$/.test(cleaned)) return null;
  return cleaned;
}
