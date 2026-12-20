import { platformSources } from "@/lib/platform/catalog";
import { dryContactsFromPages, planContactDryRun, type ContactDryRow, type DryContact, type KnownPerson } from "@/lib/platform/contacts/dry-run";
import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { listGoogleContactKeys, peopleAccessToken } from "@/lib/platform/contacts/people-read";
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

async function googleKnown(fetchImpl: FetchLike): Promise<{ known: KnownPerson[]; google: ContactDryPreview["google"] }> {
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!refresh) return { known: [], google: "not-connected" };
  const access = await peopleAccessToken(refresh, fetchImpl as typeof fetch);
  const found = await listGoogleContactKeys(access, fetchImpl as typeof fetch);
  if (!found.readable) return { known: [], google: "no-scope" };
  const known: KnownPerson[] = [];
  for (const person of found.people) {
    for (const phone of person.phones) known.push({ notionId: "", phone, email: "", where: "google" });
    for (const email of person.emails) known.push({ notionId: "", phone: "", email, where: "google" });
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
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
  if (neonPrimaryOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    const tenants = opened
      ? await opened.query<{ id: string; job_id: string; name: string | null; phone: string | null; email: string | null; business: string | null; notion_created_at: string | Date | null; native_source: string | null }>(
        `SELECT t.id, t.job_id, t.name, t.phone, t.email, j.business, j.notion_created_at, j.native_source
         FROM platform.job_tenants t
         JOIN platform.jobs j ON replace(j.notion_id, '-', '') = replace(t.job_id, '-', '')`,
      ).catch(() => [])
      : [];
    const ownedJobs = new Set<string>();
    for (const row of tenants) {
      const createdAt = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
      if (row.native_source !== "native" && !neonOwnsJob(createdAt)) continue;
      ownedJobs.add(row.job_id.replace(/-/g, "").toLowerCase());
      collected.push({
        notionId: row.id,
        business: row.business === "emporo" ? "emporo" : "emoro",
        name: row.name ?? "",
        phone: row.phone ?? "",
        email: row.email ?? "",
        jobId: row.job_id,
        googleContactId: "",
        role: "tenant",
        address: "",
      });
    }
    for (let index = collected.length - 1; index >= 0; index -= 1) {
      const row = collected[index];
      if (row && ownedJobs.has((row.jobId ?? "").replace(/-/g, "").toLowerCase()) && !tenants.some((tenant) => tenant.id === row.notionId)) collected.splice(index, 1);
    }
  }
  const unique = [...new Map(collected.map((row) => [row.notionId, row])).values()].slice(0, 40);
  const google = await googleKnown(fetchImpl);
  const notionKnown: KnownPerson[] = unique.map((row) => ({ notionId: row.notionId, phone: row.phone, email: row.email, where: "notion" }));
  const note = google.google === "no-scope"
    ? "The saved token cannot read Google Contacts. Nothing was changed."
    : google.google === "not-connected"
      ? "Google Contacts is not connected. Nothing was changed."
      : "Preview only. Nothing was written.";
  return { rows: planContactDryRun(unique, [...notionKnown, ...google.known]), google: google.google, note };
}
