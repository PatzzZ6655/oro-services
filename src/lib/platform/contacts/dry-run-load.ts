import { platformSources } from "@/lib/platform/catalog";
import { dryContactsFromPages, planContactDryRun, type ContactDryRow, type DryContact, type KnownPerson } from "@/lib/platform/contacts/dry-run";
import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { searchContactsRead } from "@/lib/platform/contacts/people-read";
import type { NotionPage } from "@/lib/platform/fields";
import { readOnlyNotionFetch, type FetchLike } from "@/lib/platform/notion";

const notionVersion = "2025-09-03";
const dayMs = 24 * 60 * 60 * 1000;

export type ContactDryPreview = {
  rows: ContactDryRow[];
  google: "read" | "not-connected" | "no-scope";
  note: string;
};

function since(now: Date): string {
  return new Date(now.getTime() - 30 * dayMs).toISOString();
}

async function queryRecent(sourceId: string, token: string, fetchImpl: FetchLike, cap: number, now: Date): Promise<NotionPage[]> {
  const call = readOnlyNotionFetch(fetchImpl);
  const response = await call(`https://api.notion.com/v1/data_sources/${sourceId}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      page_size: cap,
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      filter: { timestamp: "created_time", created_time: { on_or_after: since(now) } },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The contact list could not be read.");
  const body = (await response.json()) as { results?: unknown[] };
  return (body.results ?? []).filter((item): item is NotionPage => Boolean(item && typeof item === "object"));
}

async function googleKnown(rows: readonly DryContact[], fetchImpl: FetchLike): Promise<{ known: KnownPerson[]; google: ContactDryPreview["google"] }> {
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!refresh) return { known: [], google: "not-connected" };
  const queries = [...new Set(rows.flatMap((row) => [row.phone, row.email]).map((value) => value.trim()).filter(Boolean))].slice(0, 20);
  const known: KnownPerson[] = [];
  for (const query of queries) {
    const found = await searchContactsRead(refresh, query, fetchImpl as typeof fetch);
    if (!found.readable) return { known: [], google: "no-scope" };
    for (const phone of found.phones) known.push({ notionId: "", phone, email: "", where: "google" });
    for (const email of found.emails) known.push({ notionId: "", phone: "", email, where: "google" });
  }
  return { known, google: "read" };
}

/** Read-only preview. Google and Notion are not written. */
export async function loadContactDryRun(fetchImpl: FetchLike = fetch, now = new Date()): Promise<ContactDryPreview> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { rows: [], google: "not-connected", note: "Contacts could not be read." };
  const collected: DryContact[] = [];
  for (const business of ["emoro", "emporo"] as const) {
    const sources = platformSources[business];
    const jobs = await queryRecent(sources.jobs, token, fetchImpl, 20, now);
    const contacts = await queryRecent(sources.contacts, token, fetchImpl, 40, now);
    collected.push(...dryContactsFromPages(business, jobs, contacts));
  }
  const unique = [...new Map(collected.map((row) => [row.notionId, row])).values()].slice(0, 40);
  const google = await googleKnown(unique, fetchImpl);
  const notionKnown: KnownPerson[] = unique.map((row) => ({ notionId: row.notionId, phone: row.phone, email: row.email, where: "notion" }));
  const note = google.google === "no-scope"
    ? "The saved token cannot read Google Contacts. Nothing was changed."
    : google.google === "not-connected"
      ? "Google Contacts is not connected. Nothing was changed."
      : "Preview only. Nothing was written.";
  return { rows: planContactDryRun(unique, [...notionKnown, ...google.known]), google: google.google, note };
}
