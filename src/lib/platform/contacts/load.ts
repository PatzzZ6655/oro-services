import type { Business } from "@/lib/jobs-app/types";
import { platformSources, contactJobNames, jobAddressNames } from "@/lib/platform/catalog";
import { exampleContactJobs, unitContactJob } from "@/lib/platform/contacts/sample";
import { isDarwinBoronia } from "@/lib/platform/contacts/upsert";
import type { ContactJobInput, TenantInput } from "@/lib/platform/contacts/plan";
import { dataStatus, emailText, isLivePage, notionId, phoneText, plain, relationIds, selectName, urlText, type NotionPage } from "@/lib/platform/fields";
import { contactRole } from "@/lib/jobs-app/contact-groups";
import { readOnlyNotionFetch, type FetchLike } from "@/lib/platform/notion";

const notionVersion = "2025-09-03";
const jobCap = 40;

export type ContactPreview = {
  source: "notion" | "fixture";
  note: string;
  jobs: ContactJobInput[];
};

function dashed(id: string): string {
  const compact = id.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(compact)) return id;
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function googleId(properties: Record<string, unknown>): string {
  return plain(properties["Google Contact ID"]) || urlText(properties["Google Contact ID"]);
}

function jobAddress(properties: Record<string, unknown>): string {
  for (const name of jobAddressNames) {
    const text = plain(properties[name]);
    if (text) return text;
  }
  return "";
}

/** New Work Order jobs, with tenants read from the job relation. Contacts are not taken from the property. */
export function contactJobsFromPages(business: Business, jobPages: readonly NotionPage[], contactPages: readonly NotionPage[]): ContactJobInput[] {
  const contacts = contactPages.flatMap((page) => {
    const properties = page.properties ?? {};
    const id = notionId(page.id);
    if (!id) return [];
    const tenant: TenantInput = {
      notionId: id,
      name: plain(properties.Name),
      phone: phoneText(properties.Phone),
      email: emailText(properties.Email),
      role: contactRole(selectName(properties.Select)),
      googleContactId: googleId(properties),
    };
    return [{ tenant, jobIds: relationIds(properties[contactJobNames[business === "emoro" ? 0 : 1]] ?? properties.Jobs) }];
  });
  const jobs: ContactJobInput[] = [];
  for (const page of jobPages) {
    const properties = page.properties ?? {};
    const id = notionId(page.id);
    if (!id || dataStatus(selectName(properties.Status)) !== "New Work Order") continue;
    const linked = new Set(relationIds(properties.Contacts));
    const tenants = contacts.filter((item) => item.jobIds.includes(id) || linked.has(item.tenant.notionId)).map((item) => item.tenant);
    jobs.push({
      id,
      business,
      title: plain(properties.Job) || "Untitled job",
      address: jobAddress(properties),
      description: plain(properties["Job Description"]),
      status: "New Work Order",
      tenants: tenants.filter((tenant) => tenant.role === "tenant"),
    });
  }
  return jobs;
}

async function queryPages(sourceId: string, token: string, filter: unknown, fetchImpl: FetchLike, cap: number): Promise<NotionPage[]> {
  const pages: NotionPage[] = [];
  let cursor = "";
  const call = readOnlyNotionFetch(fetchImpl);
  do {
    const response = await call(`https://api.notion.com/v1/data_sources/${sourceId}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ page_size: 100, filter, ...(cursor ? { start_cursor: cursor } : {}) }),
    });
    if (!response.ok) throw new Error(`Notion query failed (${response.status}).`);
    const body = (await response.json()) as { results?: unknown[]; has_more?: unknown; next_cursor?: unknown };
    for (const item of body.results ?? []) {
      if (item && typeof item === "object" && isLivePage(item as NotionPage)) pages.push(item as NotionPage);
    }
    cursor = body.has_more === true && typeof body.next_cursor === "string" ? body.next_cursor : "";
  } while (cursor && pages.length < cap);
  return pages.slice(0, cap);
}

function withExamples(jobs: ContactJobInput[]): ContactJobInput[] {
  const hasDarwin = jobs.some((job) => isDarwinBoronia(job));
  const examples = hasDarwin ? [unitContactJob] : exampleContactJobs;
  return [...examples, ...jobs].slice(0, jobCap + examples.length);
}

/** Read-only. A missing token or a failed query keeps the worked examples on the page. */
export async function loadContactPreview(fetchImpl: FetchLike = fetch): Promise<ContactPreview> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { source: "fixture", note: "Notion is not connected here. The worked examples are shown.", jobs: exampleContactJobs };
  try {
    const status = { property: "Status", select: { equals: "New Work Order" } };
    const collected: ContactJobInput[] = [];
    const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
    const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
    for (const business of ["emoro", "emporo"] as const) {
      const sources = platformSources[business];
      const jobPages = await queryPages(sources.jobs, token, status, fetchImpl, jobCap);
      const relation = business === "emoro" ? "Jobs" : "Jobs (Plumbing)";
      const contactPages: NotionPage[] = [];
      for (const page of jobPages) {
        const raw = typeof page.id === "string" ? page.id : dashed(notionId(page.id));
        if (!raw) continue;
        const found = await queryPages(sources.contacts, token, { property: relation, relation: { contains: raw } }, fetchImpl, 50);
        contactPages.push(...found);
      }
      collected.push(...contactJobsFromPages(business, jobPages, contactPages));
      if (collected.length >= jobCap) break;
    }
    let jobs = collected;
    if (neonPrimaryOn()) {
      const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
      const opened = await openBillingQuery().catch(() => null);
      const ownedIds = new Set<string>();
      const ownedJobs: ContactJobInput[] = [];
      if (opened) {
        const rows = await opened.query<{ notion_id: string; business: string; title: string | null; address: string | null; description: string | null; notion_created_at: string | Date | null; native_source: string | null }>(
          `SELECT notion_id, business, title, address, description, notion_created_at, native_source
           FROM platform.jobs
           WHERE coalesce(status_raw, status, '') = 'New Work Order' AND coalesce(inactive, false) = false`,
        ).catch(() => []);
        const tenants = await opened.query<{ id: string; job_id: string; name: string | null; phone: string | null; email: string | null }>(
          `SELECT id, job_id, name, phone, email FROM platform.job_tenants`,
        ).catch(() => []);
        for (const row of rows) {
          const createdAt = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
          if (row.native_source !== "native" && !neonOwnsJob(createdAt)) continue;
          if (row.business !== "emoro" && row.business !== "emporo") continue;
          ownedIds.add(row.notion_id.replace(/-/g, "").toLowerCase());
          ownedJobs.push({
            id: row.notion_id,
            business: row.business,
            title: row.title ?? "",
            address: row.address ?? "",
            description: row.description ?? "",
            status: "New Work Order",
            tenants: tenants.filter((tenant) => tenant.job_id.replace(/-/g, "").toLowerCase() === row.notion_id.replace(/-/g, "").toLowerCase()).map((tenant) => ({
              notionId: tenant.id,
              name: tenant.name ?? "",
              phone: tenant.phone ?? "",
              email: tenant.email ?? "",
              role: "tenant" as const,
              googleContactId: "",
            })),
          });
        }
      }
      jobs = [...ownedJobs, ...collected.filter((job) => !ownedIds.has(job.id.replace(/-/g, "").toLowerCase()))];
    }
    return { source: "notion", note: "Read from Notion. Nothing was written.", jobs: withExamples(jobs.slice(0, jobCap)) };
  } catch {
    return { source: "fixture", note: "The Notion job list could not be read. The worked examples are shown.", jobs: exampleContactJobs };
  }
}
