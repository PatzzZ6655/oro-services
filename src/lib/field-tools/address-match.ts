import { attributeWhere, type ParsedAddress } from "@/lib/field-tools/address-query";
import type { CouncilRecord } from "@/lib/field-tools/lga";

export type LocalityIndex = {
  names: string[];
  lgasByName: Map<string, string[]>;
  namesByLga: Map<string, string[]>;
};

export type SearchStep = {
  where: string;
  didYouMean: boolean;
};

function addName(index: LocalityIndex, lgaCode: string, name: string) {
  const key = name.toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  if (!key) return;
  const lgas = index.lgasByName.get(key) ?? [];
  if (!lgas.includes(lgaCode)) lgas.push(lgaCode);
  index.lgasByName.set(key, lgas);
  const names = index.namesByLga.get(lgaCode) ?? [];
  if (!names.includes(key)) names.push(key);
  index.namesByLga.set(lgaCode, names);
}

function namesIn(block: CouncilRecord["water"] | undefined, lgaCode: string, index: LocalityIndex) {
  if (!block) return;
  for (const row of [...(block.retailers ?? []), ...(block.distributors ?? [])]) {
    for (const name of row.listed_localities_in_this_lga ?? []) addName(index, lgaCode, name);
  }
  for (const list of Object.values(block.suburbs_if_split ?? {})) {
    for (const name of list ?? []) addName(index, lgaCode, name);
  }
  for (const mixed of block.mixed_localities_if_split ?? []) {
    if (mixed.locality) addName(index, lgaCode, mixed.locality);
  }
}

export function buildLocalityIndex(councils: CouncilRecord[]): LocalityIndex {
  const index: LocalityIndex = { names: [], lgasByName: new Map(), namesByLga: new Map() };
  for (const council of councils) {
    namesIn(council.water, council.lga_code, index);
    namesIn(council.gas, council.lga_code, index);
    namesIn(council.electricity, council.lga_code, index);
  }
  index.names = [...index.lgasByName.keys()];
  return index;
}

function damerau(left: string, right: string): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const score: number[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => 0));
  for (let row = 0; row < rows; row += 1) score[row]![0] = row;
  for (let col = 0; col < cols; col += 1) score[0]![col] = col;
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      let best = Math.min(score[row - 1]![col]! + 1, score[row]![col - 1]! + 1, score[row - 1]![col - 1]! + cost);
      if (row > 1 && col > 1 && left[row - 1] === right[col - 2] && left[row - 2] === right[col - 1]) {
        best = Math.min(best, score[row - 2]![col - 2]! + 1);
      }
      score[row]![col] = best;
    }
  }
  return score[left.length]![right.length]!;
}

function wordKey(value: string): string {
  return value.split(" ").filter(Boolean).sort().join(" ");
}

/** Closest known suburb. Distance 0 is an exact match, including the same words in another order. */
export function matchLocality(typed: string, index: LocalityIndex): { name: string; distance: number } | null {
  const key = typed.toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  if (!key) return null;
  if (index.lgasByName.has(key)) return { name: key, distance: 0 };
  const typedWords = wordKey(key);
  let best: { name: string; distance: number } | null = null;
  const limit = key.length <= 4 ? 1 : 2;
  for (const name of index.names) {
    const distance = wordKey(name) === typedWords ? 0 : damerau(key, name);
    if (distance > limit) continue;
    if (!best || distance < best.distance || (distance === best.distance && name.startsWith(key) && !best.name.startsWith(key))) {
      best = { name, distance };
    }
  }
  return best;
}

/** Other suburbs in the same council, closest in spelling first. */
export function neighbourLocalities(locality: string, index: LocalityIndex, limit = 12): string[] {
  const lgas = index.lgasByName.get(locality) ?? [];
  const pool = new Set<string>();
  for (const lga of lgas) {
    for (const name of index.namesByLga.get(lga) ?? []) {
      if (name !== locality) pool.add(name);
    }
  }
  return [...pool].sort((a, b) => damerau(locality, a) - damerau(locality, b) || a.localeCompare(b)).slice(0, limit);
}

function step(parsed: ParsedAddress, localities: string[], roadType: string | null, roadTypes: string[] | undefined, didYouMean: boolean): SearchStep | null {
  const where = attributeWhere({
    houseNumber: parsed.houseNumber,
    houseSuffix: parsed.houseSuffix,
    unit: parsed.unit,
    roadName: parsed.roadName,
    roadType,
    roadTypes,
    localities,
  });
  return where ? { where, didYouMean } : null;
}

/** Ordered Vicmap queries. Later steps run only when the earlier one finds nothing. */
export function searchPlan(parsed: ParsedAddress, index: LocalityIndex): SearchStep[] {
  if (!parsed.locality) return [];
  const matched = matchLocality(parsed.locality, index);
  const primary = matched?.name ?? parsed.locality;
  const corrected = matched != null && matched.distance > 0;
  const defaultType = parsed.roadTypes[0] ?? null;
  const alternates = parsed.roadTypes.slice(1);
  const steps: SearchStep[] = [];
  if (parsed.numRoadAddress && /^[A-Z0-9 /-]+$/.test(parsed.numRoadAddress)) {
    const road = parsed.numRoadAddress.replace(/'/g, "''");
    const place = primary.replace(/'/g, "''");
    steps.push({ where: `num_road_address='${road}' AND locality_name='${place}'`, didYouMean: corrected });
  } else {
    const first = step(parsed, [primary], defaultType, undefined, corrected);
    if (first) steps.push(first);
  }
  if (alternates.length > 0) {
    const alternate = step(parsed, [primary], null, alternates, true);
    if (alternate) steps.push(alternate);
  }
  const neighbours = neighbourLocalities(primary, index).filter((name) => name !== primary);
  if (neighbours.length > 0) {
    const wider = step(parsed, neighbours, alternates.length > 0 ? null : defaultType, alternates.length > 0 ? parsed.roadTypes : undefined, true);
    if (wider) steps.push(wider);
  }
  return steps;
}
