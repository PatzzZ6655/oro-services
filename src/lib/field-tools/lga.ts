export const EXCLUDED_LGA_NAMES = ["BASS COAST", "BAW BAW", "SOUTH GIPPSLAND"] as const;

const excluded = new Set<string>(EXCLUDED_LGA_NAMES);

export type SourceRef = {
  url?: string | null;
  page?: string | null;
  file?: string | null;
};

export type PermitLink = {
  url?: string | null;
  source_url?: string | null;
} | null;

export type UtilityMember = {
  name: string;
  assignment_source?: SourceRef | null;
  listed_localities_in_this_lga?: string[] | null;
};

export type UtilityBlock = {
  status?: string;
  retailers?: UtilityMember[];
  distributors?: UtilityMember[];
  suburbs_if_split?: Record<string, string[]> | null;
  mixed_localities_if_split?: { locality?: string; shares?: { name?: string }[] }[] | null;
  lookup_if_split?: string | null;
  lookup?: { energy_vic?: string | null } | null;
};

export type CouncilRecord = {
  council_name: string;
  lga_name: string;
  lga_official_name: string;
  lga_code: string;
  classification?: string;
  phone?: string | null;
  phone_source?: SourceRef | null;
  website?: string | null;
  website_source?: SourceRef | null;
  building_permits?: PermitLink;
  planning_permits?: PermitLink;
  hard_rubbish?: PermitLink;
  legal_point_of_discharge?: PermitLink;
  water: UtilityBlock;
  gas: UtilityBlock;
  electricity: UtilityBlock;
};

export type ProviderRecord = {
  source_urls?: unknown;
  [key: string]: unknown;
};

export type CouncilPack = {
  councils: CouncilRecord[];
  providers: {
    water: Record<string, ProviderRecord>;
    gas: Record<string, ProviderRecord>;
    electricity: Record<string, ProviderRecord>;
  };
  statewide_lookups?: {
    find_water_corporation?: { url?: string | null };
    find_energy_distributor?: { url?: string | null };
  };
};

export type MatchKind = "only" | "match" | "mixed" | "other";

export type FieldLink = { label: string; url: string | null };

export type ProviderView = {
  name: string;
  match: MatchKind;
  onSuburbList: boolean | null;
  phones: FieldLink[];
  applications: FieldLink[];
  website: string | null;
  addressCheckUrl: string | null;
  sourceUrl: string | null;
};

export type UtilityGroup = {
  split: boolean;
  note: string | null;
  providers: ProviderView[];
};

export type CouncilView = {
  name: string;
  lgaCode: string;
  lgaName: string;
  lgaOfficialName: string;
  phone: string | null;
  phoneSourceUrl: string | null;
  website: string | null;
  websiteSourceUrl: string | null;
  buildingPermitUrl: string | null;
  planningPermitUrl: string | null;
  hardRubbishUrl: string | null;
  legalPointOfDischargeUrl: string | null;
};

const WATER_PHONES = [
  ["phone_general", "General"],
  ["phone_develop_and_build", "Develop and build"],
  ["phone_property_development", "Property development"],
  ["phone_propertyconnect", "PropertyConnect"],
  ["phone_faults", "Faults"],
] as const;

const GAS_PHONES = [
  ["phone_general", "General"],
  ["phone_faults", "Faults"],
  ["phone_leaks", "Leaks"],
] as const;

const ELECTRICITY_PHONES = [
  ["phone_general", "General"],
  ["phone_faults", "Faults"],
] as const;

const WATER_LINKS = [
  ["connections_url", "New connection"],
  ["build_over_url", "Build over easement"],
  ["property_service_plans_url", "Property service plans"],
  ["asset_location_url", "Locate assets"],
] as const;

const GAS_LINKS = [["new_connection_url", "New connection"]] as const;

export function localityKey(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function metroCouncils(pack: CouncilPack): CouncilRecord[] {
  return pack.councils.filter((council) => {
    const name = council.lga_name.trim().toUpperCase();
    if (excluded.has(name)) return false;
    if (council.classification && council.classification !== "metropolitan_melbourne") return false;
    return true;
  });
}

export function councilByLgaCode(pack: CouncilPack, code: string): CouncilRecord | null {
  const wanted = code.trim();
  if (!/^\d{1,4}$/.test(wanted)) return null;
  return metroCouncils(pack).find((council) => council.lga_code === wanted) ?? null;
}

export function councilChoices(pack: CouncilPack): { lgaCode: string; name: string }[] {
  return metroCouncils(pack)
    .map((council) => ({ lgaCode: council.lga_code, name: council.council_name }))
    .sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function permitUrl(value: PermitLink | undefined): string | null {
  if (!value || typeof value !== "object") return null;
  return text(value.url);
}

function sourcePage(value: SourceRef | null | undefined): string | null {
  if (!value) return null;
  return text(value.page) ?? text(value.url) ?? text(value.file);
}

export function councilView(council: CouncilRecord): CouncilView {
  return {
    name: council.council_name,
    lgaCode: council.lga_code,
    lgaName: council.lga_name,
    lgaOfficialName: council.lga_official_name,
    phone: text(council.phone),
    phoneSourceUrl: sourcePage(council.phone_source),
    website: text(council.website),
    websiteSourceUrl: sourcePage(council.website_source),
    buildingPermitUrl: permitUrl(council.building_permits),
    planningPermitUrl: permitUrl(council.planning_permits),
    hardRubbishUrl: permitUrl(council.hard_rubbish),
    legalPointOfDischargeUrl: permitUrl(council.legal_point_of_discharge),
  };
}

function members(block: UtilityBlock): UtilityMember[] {
  const rows = block.retailers ?? block.distributors ?? [];
  return rows.filter((row) => typeof row?.name === "string" && row.name.trim().length > 0);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function listFor(block: UtilityBlock, member: UtilityMember): string[] {
  const split = block.suburbs_if_split;
  if (split && Array.isArray(split[member.name])) return stringList(split[member.name]);
  return stringList(member.listed_localities_in_this_lga);
}

function owned(record: ProviderRecord | undefined, key: string): { present: boolean; value: string | null } {
  if (!record || !Object.prototype.hasOwnProperty.call(record, key)) return { present: false, value: null };
  return { present: true, value: text(record[key]) };
}

function lines(record: ProviderRecord | undefined, pairs: readonly (readonly [string, string])[]): FieldLink[] {
  const result: FieldLink[] = [];
  for (const [key, label] of pairs) {
    const field = owned(record, key);
    if (!field.present) continue;
    result.push({ label, url: field.value });
  }
  return result;
}

function firstSource(record: ProviderRecord | undefined): string | null {
  if (!Array.isArray(record?.source_urls)) return null;
  for (const url of record.source_urls) {
    const found = text(url);
    if (found) return found;
  }
  return null;
}

function assignmentSource(member: UtilityMember): string | null {
  return sourcePage(member.assignment_source);
}

function statewide(pack: CouncilPack, kind: "water" | "energy"): string | null {
  const lookups = pack.statewide_lookups;
  if (kind === "water") return text(lookups?.find_water_corporation?.url);
  return text(lookups?.find_energy_distributor?.url);
}

function addressCheck(
  kind: "water" | "gas" | "electricity",
  pack: CouncilPack,
  council: CouncilRecord,
  record: ProviderRecord | undefined,
): string | null {
  if (kind === "gas") {
    const own = owned(record, "availability_check_url");
    if (own.present && own.value) return own.value;
    return text(council.gas.lookup?.energy_vic) ?? statewide(pack, "energy");
  }
  if (kind === "water") return text(council.water.lookup_if_split) ?? statewide(pack, "water");
  return text(council.electricity.lookup_if_split) ?? statewide(pack, "energy");
}

function matchKinds(names: string[], block: UtilityBlock, lists: Map<string, string[]>, locality: string | null): Map<string, MatchKind> {
  const result = new Map<string, MatchKind>();
  const split = block.status === "split" && names.length > 1;
  if (!split) {
    for (const name of names) result.set(name, "only");
    return result;
  }
  if (!locality) {
    for (const name of names) result.set(name, "other");
    return result;
  }
  const key = localityKey(locality);
  const mixed = (block.mixed_localities_if_split ?? []).find((row) => localityKey(row.locality ?? "") === key);
  if (mixed) {
    const mixedNames = new Set(stringList((mixed.shares ?? []).map((share) => share.name)));
    for (const name of names) result.set(name, mixedNames.has(name) ? "mixed" : "other");
    return result;
  }
  const listed = names.filter((name) => (lists.get(name) ?? []).some((item) => localityKey(item) === key));
  if (listed.length === 1) {
    for (const name of names) result.set(name, name === listed[0] ? "match" : "other");
    return result;
  }
  if (listed.length > 1) {
    const both = new Set(listed);
    for (const name of names) result.set(name, both.has(name) ? "mixed" : "other");
    return result;
  }
  for (const name of names) result.set(name, "other");
  return result;
}

function groupNote(split: boolean, views: ProviderView[]): string | null {
  if (!split) {
    if (views.some((view) => view.onSuburbList === false)) {
      return "This suburb is not on the published suburb list. Confirm on the address-check link.";
    }
    return null;
  }
  if (views.some((view) => view.match === "mixed")) {
    return "This locality sits on more than one provider in the official list. Confirm on the address-check link.";
  }
  if (views.some((view) => view.match === "match")) {
    return "The suburb-list match is highlighted. Confirm on the address-check link before you rely on it.";
  }
  if (views.every((view) => view.onSuburbList == null)) {
    return "No suburb was available to match the official list. Every provider in this council is shown. Confirm on the address-check link.";
  }
  return "This locality was not on one provider's suburb list. Confirm on the address-check link.";
}

function groupFor(
  kind: "water" | "gas" | "electricity",
  pack: CouncilPack,
  council: CouncilRecord,
  locality: string | null,
): UtilityGroup {
  const block = council[kind];
  const rows = members(block);
  const names = rows.map((row) => row.name);
  const lists = new Map(rows.map((row) => [row.name, listFor(block, row)]));
  const matches = matchKinds(names, block, lists, locality);
  const catalog = pack.providers[kind];
  const phonePairs = kind === "water" ? WATER_PHONES : kind === "gas" ? GAS_PHONES : ELECTRICITY_PHONES;
  const linkPairs = kind === "water" ? WATER_LINKS : kind === "gas" ? GAS_LINKS : [];
  const key = locality ? localityKey(locality) : "";
  const providers = rows.map((row) => {
    const record = catalog[row.name];
    const list = lists.get(row.name) ?? [];
    const onSuburbList = key && list.length > 0 ? list.some((item) => localityKey(item) === key) : null;
    let phones = lines(record, phonePairs);
    if (phones.length === 0) phones = [{ label: "General", url: null }];
    let applications = lines(record, linkPairs);
    if (applications.length === 0) applications = [{ label: "Application", url: null }];
    const website = owned(record, "website");
    return {
      name: row.name,
      match: matches.get(row.name) ?? "other",
      onSuburbList,
      phones,
      applications,
      website: website.present ? website.value : text(record?.website),
      addressCheckUrl: addressCheck(kind, pack, council, record),
      sourceUrl: firstSource(record) ?? assignmentSource(row),
    };
  });
  return {
    split: block.status === "split" && providers.length > 1,
    note: groupNote(block.status === "split" && providers.length > 1, providers),
    providers,
  };
}

export function describeUtilities(
  pack: CouncilPack,
  council: CouncilRecord,
  locality: string | null,
): { water: UtilityGroup; gas: UtilityGroup; electricity: UtilityGroup } {
  return {
    water: groupFor("water", pack, council, locality),
    gas: groupFor("gas", pack, council, locality),
    electricity: groupFor("electricity", pack, council, locality),
  };
}

export function emptyUtilityGroup(): UtilityGroup {
  return { split: false, note: null, providers: [] };
}
