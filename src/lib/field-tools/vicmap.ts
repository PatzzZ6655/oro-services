import "server-only";
import { eziEqualsWhere, isSafeEzi, parseAddress, suggestWhere } from "@/lib/field-tools/address-query";
import { searchPlan, type LocalityIndex } from "@/lib/field-tools/address-match";
import type { AddressHit } from "@/lib/field-tools/result";

export type { AddressHit };

const ADDRESS_LAYER =
  "https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Address/FeatureServer/0/query";
const LGA_TABLE =
  "https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Address/FeatureServer/14/query";

const USER_AGENT = "orosvc-field-tools/1.0 (+https://www.orosvc.com)";

type Feature = { attributes?: Record<string, unknown> };

async function arcgisQuery(endpoint: string, where: string, outFields: string, count: number, timeoutMs: number): Promise<Feature[] | null> {
  const url = new URL(endpoint);
  url.searchParams.set("where", where);
  url.searchParams.set("outFields", outFields);
  url.searchParams.set("returnGeometry", "false");
  url.searchParams.set("f", "json");
  url.searchParams.set("resultRecordCount", String(count));
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { error?: unknown; features?: Feature[] };
    if (body.error || !Array.isArray(body.features)) return null;
    return body.features;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function hitFrom(attributes: Record<string, unknown> | undefined): AddressHit | null {
  const eziAddress = text(attributes?.ezi_address);
  const lgaCode = text(attributes?.lga_code);
  if (!eziAddress || !lgaCode || !/^\d{3}$/.test(lgaCode)) return null;
  return {
    eziAddress,
    locality: text(attributes?.locality_name),
    lgaCode,
    postcode: text(attributes?.postcode),
  };
}

function uniqueHits(features: Feature[]): AddressHit[] {
  const hits: AddressHit[] = [];
  const seen = new Set<string>();
  for (const feature of features) {
    const hit = hitFrom(feature.attributes);
    if (!hit || seen.has(hit.eziAddress)) continue;
    seen.add(hit.eziAddress);
    hits.push(hit);
  }
  return hits;
}

function preferBaseAddress(hits: AddressHit[], unitAsked: boolean): AddressHit[] {
  if (unitAsked) return hits;
  const base = hits.filter((hit) => !/^\d+\//.test(hit.eziAddress));
  return base.length > 0 ? base : hits;
}

export async function searchAddresses(
  query: string,
  index: LocalityIndex,
): Promise<{ ok: true; hits: AddressHit[]; didYouMean: boolean } | { ok: false; reason: "invalid" | "geocode" }> {
  const parsed = parseAddress(query);
  if (!parsed) return { ok: false, reason: "invalid" };
  const steps = searchPlan(parsed, index);
  if (steps.length === 0) return { ok: false, reason: "invalid" };
  for (const step of steps) {
    const features = await arcgisQuery(ADDRESS_LAYER, step.where, "ezi_address,locality_name,lga_code,postcode", 8, 18000);
    if (!features) return { ok: false, reason: "geocode" };
    const hits = preferBaseAddress(uniqueHits(features), Boolean(parsed.unit)).slice(0, 8);
    if (hits.length > 0) return { ok: true, hits, didYouMean: step.didYouMean };
  }
  return { ok: true, hits: [], didYouMean: false };
}

export async function suggestAddresses(query: string): Promise<AddressHit[]> {
  const where = suggestWhere(query);
  if (!where) return [];
  const features = await arcgisQuery(ADDRESS_LAYER, where, "ezi_address,locality_name,lga_code,postcode", 6, 8000);
  if (!features) return [];
  return uniqueHits(features).slice(0, 6);
}

export async function addressByEzi(eziAddress: string): Promise<{ ok: true; hit: AddressHit | null } | { ok: false; reason: "geocode" }> {
  if (!isSafeEzi(eziAddress)) return { ok: true, hit: null };
  const features = await arcgisQuery(
    ADDRESS_LAYER,
    eziEqualsWhere(eziAddress),
    "ezi_address,locality_name,lga_code,postcode",
    3,
    20000,
  );
  if (!features) return { ok: false, reason: "geocode" };
  return { ok: true, hit: uniqueHits(features)[0] ?? null };
}

/** Live gazetted name from Vicmap Address table 14. "error" means the table did not answer. */
export async function fetchGazettedName(code: string): Promise<string | null | "error"> {
  if (!/^\d{3}$/.test(code)) return "error";
  const features = await arcgisQuery(LGA_TABLE, `lga_code='${code}'`, "lga_code,gazetted_lga_name", 5, 8000);
  if (!features) return "error";
  for (const feature of features) {
    if (text(feature.attributes?.lga_code) !== code) continue;
    const name = text(feature.attributes?.gazetted_lga_name);
    if (name) return name;
  }
  return null;
}
