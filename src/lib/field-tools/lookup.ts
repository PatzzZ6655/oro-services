import "server-only";
import { buildLocalityIndex } from "@/lib/field-tools/address-match";
import { cleanLocality } from "@/lib/field-tools/address-query";
import { councilByLgaCode, councilView, describeUtilities, emptyUtilityGroup } from "@/lib/field-tools/lga";
import { councilPack } from "@/lib/field-tools/pack";
import type { LookupBody } from "@/lib/field-tools/result";
import { addressByEzi, fetchGazettedName, searchAddresses, suggestAddresses, type AddressHit } from "@/lib/field-tools/vicmap";

const localities = buildLocalityIndex(councilPack.councils);

export type { LookupBody };

const outsideMessage = "This address is outside the 31 metropolitan councils in this tool.";
const tableMessage = "The Vicmap LGA name table did not respond. The council was matched on the address lga_code.";

async function resultFor(code: string, locality: string | null, address: AddressHit | null): Promise<LookupBody> {
  const council = councilByLgaCode(councilPack, code);
  const gazetted = await fetchGazettedName(code);
  const liveName = gazetted === "error" ? null : gazetted;
  const storedName = council?.lga_official_name ?? null;
  const utilities = council ? describeUtilities(councilPack, council, locality) : null;
  const messages = [
    council ? null : outsideMessage,
    gazetted === "error" ? tableMessage : null,
  ].filter((item): item is string => Boolean(item));
  return {
    ok: true,
    kind: "result",
    message: messages.length > 0 ? messages.join(" ") : null,
    address,
    lgaCode: code,
    gazettedLgaName: liveName ?? storedName,
    lgaNameSource: liveName ? "vicmap-table" : storedName ? "stored" : "none",
    outsidePack: !council,
    council: council ? councilView(council) : null,
    water: utilities?.water ?? emptyUtilityGroup(),
    gas: utilities?.gas ?? emptyUtilityGroup(),
    electricity: utilities?.electricity ?? emptyUtilityGroup(),
  };
}

export async function lookupAddress(query: string): Promise<LookupBody> {
  const found = await searchAddresses(query, localities);
  if (!found.ok && found.reason === "invalid") {
    return { ok: false, message: "Type a house number, street and suburb. For example, 2/15 Smith St, Bentleigh." };
  }
  if (!found.ok) {
    return { ok: false, message: "Address search didn't respond. Pick the council below, or try the address again." };
  }
  if (found.hits.length === 0) {
    return { ok: false, message: "No Vicmap address matched. Check the street and suburb, or pick the council below." };
  }
  if (found.hits.length > 1 || found.didYouMean) {
    return {
      ok: true,
      kind: "choices",
      message: found.didYouMean ? "Did you mean one of these?" : "Several addresses matched. Choose one.",
      candidates: found.hits,
    };
  }
  const hit = found.hits[0]!;
  return resultFor(hit.lgaCode, hit.locality, hit);
}

export async function lookupEzi(eziAddress: string): Promise<LookupBody> {
  const found = await addressByEzi(eziAddress);
  if (!found.ok) {
    return { ok: false, message: "Address search didn't respond. Pick the council below, or try the address again." };
  }
  if (!found.hit) {
    return { ok: false, message: "No Vicmap address matched. Check the street and suburb, or pick the council below." };
  }
  return resultFor(found.hit.lgaCode, found.hit.locality, found.hit);
}

export async function lookupCouncil(lgaCode: string, localityRaw: string): Promise<LookupBody> {
  const council = councilByLgaCode(councilPack, lgaCode);
  if (!council) return { ok: false, message: "That council isn't in the metropolitan list." };
  const locality = localityRaw.trim() ? cleanLocality(localityRaw) : null;
  if (localityRaw.trim() && !locality) return { ok: false, message: "Type the suburb in letters, or leave it blank." };
  return resultFor(council.lga_code, locality, null);
}

export async function lookupSuggest(query: string): Promise<AddressHit[]> {
  return suggestAddresses(query);
}
