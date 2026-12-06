import "server-only";

import { neon } from "@neondatabase/serverless";
import { platformSources } from "@/lib/platform/catalog";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { mapContact, mapCustomer, mapJob, mapProperty } from "@/lib/platform/map";
import { queryDataSource, type FetchLike } from "@/lib/platform/notion";
import { historyFromRecords, mergePeople, peopleFromHistory, type CleanupPerson, type HistoryJob, type HistoryRecords } from "@/lib/platform/contacts/cleanup";
import type { Business } from "@/lib/jobs-app/types";

async function loadNotion(fetchImpl: FetchLike): Promise<CleanupPerson[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  const businesses: Business[] = ["emoro", "emporo"];
  const jobs: HistoryRecords["jobs"][number][] = [];
  const contacts: HistoryRecords["contacts"][number][] = [];
  const customers: HistoryRecords["customers"][number][] = [];
  const properties: { notionId: string; address: string }[] = [];
  for (const business of businesses) {
    const sources = platformSources[business];
    const [jobPages, contactPages, customerPages, propertyPages] = await Promise.all([
      queryDataSource(sources.jobs, `${business} jobs`, token, fetchImpl),
      queryDataSource(sources.contacts, `${business} contacts`, token, fetchImpl),
      queryDataSource(sources.customers, `${business} customers`, token, fetchImpl),
      queryDataSource(sources.properties, `${business} properties`, token, fetchImpl),
    ]);
    const mappedContacts = contactPages.pages.map((page) => mapContact(business, page));
    contacts.push(...mappedContacts);
    customers.push(...customerPages.pages.map((page) => mapCustomer(business, page)));
    properties.push(...propertyPages.pages.map((page) => mapProperty(business, page)));
    jobs.push(...jobPages.pages.map((page) => mapJob(business, page, mappedContacts)));
  }
  return peopleFromHistory(historyFromRecords({ jobs, contacts, customers, properties }));
}

async function loadPlatform(): Promise<CleanupPerson[]> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!url) return [];
  const sql = neon(databaseConnectionString(url));
  const rows = await sql.query(
    `SELECT COALESCE(p.address, '') AS address,
            COALESCE(j.description, '') AS description,
            COALESCE(to_char(j.notion_created_at, 'YYYY-MM-DD'), '') AS created_at,
            COALESCE(c.name, '') AS contact_name,
            COALESCE(c.phone, '') AS contact_phone,
            COALESCE(c.email, '') AS contact_email,
            COALESCE(c.role, '') AS contact_role,
            COALESCE(cust.name, '') AS pm_name,
            COALESCE(cust.phone, '') AS pm_phone,
            COALESCE(cust.email, '') AS pm_email,
            COALESCE(j.business, '') AS business
     FROM platform.jobs j
     LEFT JOIN platform.properties p ON p.notion_id = j.property_id
     LEFT JOIN platform.job_contacts jc ON jc.job_id = j.notion_id
     LEFT JOIN platform.contacts c ON c.notion_id = jc.contact_id
     LEFT JOIN platform.contacts cust ON cust.notion_id = j.customer_id`,
  ) as {
    address: string;
    description: string;
    created_at: string;
    contact_name: string;
    contact_phone: string;
    contact_email: string;
    contact_role: string;
    pm_name: string;
    pm_phone: string;
    pm_email: string;
    business: string;
  }[];
  const jobs = new Map<string, HistoryJob>();
  for (const row of rows) {
    const business = row.business === "emoro" || row.business === "emporo" ? row.business : undefined;
    const key = `${business ?? ""}|${row.address}|${row.created_at}|${row.pm_email}|${row.description}`;
    const job = jobs.get(key) ?? {
      address: row.address,
      description: row.description,
      createdAt: row.created_at,
      business,
      tenants: [],
      pm: row.pm_name || row.pm_phone || row.pm_email ? { name: row.pm_name, phone: row.pm_phone, email: row.pm_email, agency: row.pm_name } : undefined,
    };
    if ((row.contact_role === "tenant" || row.contact_role === "owner") && (row.contact_name || row.contact_phone || row.contact_email)) {
      job.tenants.push({ name: row.contact_name, phone: row.contact_phone, email: row.contact_email, role: row.contact_role });
    }
    jobs.set(key, job);
  }
  return peopleFromHistory([...jobs.values()]);
}

/** Read every past tenant and property manager. Nothing is written. */
export async function loadHistoryPeople(fetchImpl: FetchLike = fetch): Promise<{ people: CleanupPerson[]; note: string }> {
  const notes: string[] = [];
  let notion: CleanupPerson[] = [];
  let platform: CleanupPerson[] = [];
  try {
    notion = await loadNotion(fetchImpl);
    notes.push(notion.length > 0 ? `Notion ${notion.length}` : "Notion had no people");
  } catch {
    notes.push("Notion could not be read");
  }
  try {
    platform = await loadPlatform();
    if (platform.length > 0) notes.push(`platform ${platform.length}`);
  } catch {
    notes.push("platform jobs could not be read");
  }
  return { people: mergePeople(notion, platform), note: `${notes.join(". ")}. Nothing was written.` };
}
