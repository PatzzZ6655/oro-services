import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { neonOwnsJob } from "@/lib/platform/cutover/source";
import { listAllNotionJobs } from "@/lib/sms-reply-jobs";

export type OpenClawContact = { id: string; name: string; phone: string; email: string; role: string };

export type OpenClawJob = {
  brand: string;
  id: string;
  url: string;
  title: string;
  status: string;
  customer: string;
  address: string;
  work: string;
  description: string;
  phone: string;
  tenant: string;
  contact_ids: string[];
  address_link: string;
  cal_id: string;
  scheduled: string;
  scheduledEnd: string;
  vacant: boolean;
  vacantCollectKeys: boolean;
  contactParty: string;
  pm_name: string;
  pm_phone: string;
  pmEmail: string;
  agency: string;
  agencyAddress: string;
  completedAt: string;
  keysReturned: boolean;
  createdAt: string;
  native: boolean;
  source: "own" | "notion";
  tenants: OpenClawContact[];
  contacts: OpenClawContact[];
};

function notionUrl(id: string): string {
  return `https://www.notion.so/${id.replace(/-/g, "")}`;
}

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

/** Read-only OpenClaw job list. Post-cutoff and native jobs come from the own database. */
export async function loadOpenClawJobs(): Promise<{ ok: true; jobs: OpenClawJob[] } | { ok: false; status: number; message: string }> {
  const listed = await listAllNotionJobs();
  if (!listed.body.ok) return { ok: false, status: listed.status, message: listed.body.message };
  const opened = await openBillingQuery().catch(() => null);
  const owned = new Map<string, OpenClawJob>();
  if (opened && neonPrimaryOn()) {
    const rows = await opened.query<{
      notion_id: string;
      business: string;
      title: string | null;
      status: string | null;
      status_raw: string | null;
      address: string | null;
      description: string | null;
      scheduled_at: string | null;
      scheduled_end: string | null;
      address_url: string | null;
      google_calendar_event_id: string | null;
      contact_party: string | null;
      contact_state: string | null;
      completed_at: string | null;
      keys_returned: boolean | null;
      notion_created_at: string | Date | null;
      native_source: string | null;
      customer_name: string | null;
      customer_phone: string | null;
      customer_company: string | null;
      pm_email: string | null;
      property_address: string | null;
    }>(
      `SELECT j.notion_id, j.business, j.title, j.status, j.status_raw, j.address, j.description,
              j.scheduled_at, j.scheduled_end, j.address_url, j.google_calendar_event_id, j.contact_party, j.contact_state,
              j.completed_at, j.keys_returned, j.notion_created_at, j.native_source,
              c.name AS customer_name, c.phone AS customer_phone, c.company AS customer_company, c.email AS pm_email,
              p.address AS property_address
       FROM platform.jobs j
       LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
       LEFT JOIN platform.properties p ON p.notion_id = j.property_id
       WHERE coalesce(j.inactive, false) = false`,
    ).catch(() => []);
    const tenants = await opened.query<{ id: string; job_id: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT id, job_id, name, phone, email FROM platform.job_tenants`,
    ).catch(() => []);
    const links = await opened.query<{ job_id: string; contact_id: string; role: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT jc.job_id, jc.contact_id, jc.role, c.name, c.phone, c.email
       FROM platform.job_contacts jc
       LEFT JOIN platform.contacts c ON c.notion_id = jc.contact_id`,
    ).catch(() => []);
    for (const row of rows) {
      const createdAt = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
      const native = row.native_source === "native";
      if (!native && !neonOwnsJob(createdAt)) continue;
      const jobTenants = tenants.filter((tenant) => sameId(tenant.job_id) === sameId(row.notion_id)).map((tenant) => ({
        id: tenant.id,
        name: tenant.name ?? "",
        phone: tenant.phone ?? "",
        email: tenant.email ?? "",
        role: "tenant",
      }));
      const jobContacts = links.filter((link) => sameId(link.job_id) === sameId(row.notion_id)).map((link) => ({
        id: link.contact_id,
        name: link.name ?? "",
        phone: link.phone ?? "",
        email: link.email ?? "",
        role: link.role,
      }));
      const first = jobTenants[0];
      owned.set(sameId(row.notion_id), {
        brand: row.business,
        id: row.notion_id,
        url: notionUrl(row.notion_id),
        title: row.title ?? "",
        status: (row.status_raw || row.status || "").trim(),
        customer: row.customer_name ?? "",
        address: row.address ?? "",
        work: row.description ?? "",
        description: row.description ?? "",
        phone: first?.phone ?? "",
        tenant: first?.name ?? "",
        contact_ids: [...jobTenants, ...jobContacts].map((contact) => contact.id),
        address_link: row.address_url ?? "",
        cal_id: row.google_calendar_event_id ?? "",
        scheduled: row.scheduled_at ?? "",
        scheduledEnd: row.scheduled_end ?? "",
        vacant: (row.contact_party ?? "") === "vacant" || row.contact_state === "vacant_key_pickup",
        vacantCollectKeys: row.contact_state === "vacant_key_pickup" || (row.contact_party ?? "") === "vacant",
        contactParty: row.contact_party ?? "",
        pm_name: row.customer_name ?? "",
        pm_phone: row.customer_phone ?? "",
        pmEmail: row.pm_email ?? "",
        agency: row.customer_company || row.customer_name || "",
        agencyAddress: row.property_address ?? "",
        completedAt: row.completed_at ?? "",
        keysReturned: row.keys_returned === true,
        createdAt,
        native,
        source: "own",
        tenants: jobTenants,
        contacts: jobContacts,
      });
    }
  }
  const jobs: OpenClawJob[] = [];
  const seen = new Set<string>();
  for (const job of listed.body.jobs) {
    const key = sameId(job.jobId);
    seen.add(key);
    const own = owned.get(key);
    if (own) {
      jobs.push(own);
      continue;
    }
    jobs.push({
      brand: job.business,
      id: job.jobId,
      url: notionUrl(job.jobId),
      title: job.title,
      status: job.status,
      customer: job.customer ?? "",
      address: job.address,
      work: job.description ?? "",
      description: job.description ?? "",
      phone: job.tenantPhone ?? "",
      tenant: job.tenant ?? "",
      contact_ids: [],
      address_link: "",
      cal_id: "",
      scheduled: job.scheduled,
      scheduledEnd: "",
      vacant: job.vacant === true,
      vacantCollectKeys: job.vacant === true,
      contactParty: job.contactParty ?? "",
      pm_name: "",
      pm_phone: "",
      pmEmail: job.pmEmail ?? "",
      agency: job.customer ?? "",
      agencyAddress: "",
      completedAt: job.completedAt ?? "",
      keysReturned: job.keysReturned === true,
      createdAt: job.createdAt ?? "",
      native: job.native === true,
      source: "notion",
      tenants: job.tenant ? [{ id: "", name: job.tenant, phone: job.tenantPhone ?? "", email: job.tenantEmail ?? "", role: "tenant" }] : [],
      contacts: [],
    });
  }
  for (const job of owned.values()) {
    if (!seen.has(sameId(job.id))) jobs.push(job);
  }
  return { ok: true, jobs };
}
