import "server-only";

import { companyLabel, contactLabel } from "@/lib/platform/contacts/creation-save";

const groupList = "https://people.googleapis.com/v1/contactGroups?pageSize=200";
const groupCreate = "https://people.googleapis.com/v1/contactGroups";

type FetchLike = typeof fetch;

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Read contact groups, then create any ORO label that is missing. Used only when a confirmed apply or live save runs. */
export async function ensureContactGroups(token: string, names: readonly string[], fetchImpl: FetchLike = fetch): Promise<Record<string, string>> {
  const wanted = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const found: Record<string, string> = {};
  let page = "";
  do {
    const url = page ? `${groupList}&pageToken=${encodeURIComponent(page)}` : groupList;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) break;
    const payload = (await response.json()) as { contactGroups?: unknown[]; nextPageToken?: unknown };
    for (const item of payload.contactGroups ?? []) {
      if (!item || typeof item !== "object") continue;
      const row = item as { resourceName?: unknown; name?: unknown };
      const name = textOf(row.name);
      const resource = textOf(row.resourceName);
      if (name && resource) found[name] = resource;
    }
    page = textOf(payload.nextPageToken);
  } while (page);
  for (const name of wanted) {
    if (found[name]) continue;
    const response = await fetchImpl(groupCreate, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ contactGroup: { name } }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) continue;
    const created = (await response.json()) as { resourceName?: unknown; name?: unknown };
    const resource = textOf(created.resourceName);
    if (resource) found[textOf(created.name) || name] = resource;
  }
  return found;
}

export const oroLabelNames = [contactLabel.tenant, contactLabel.pm, contactLabel.owner, contactLabel.trade, companyLabel.emoro, companyLabel.emporo];
