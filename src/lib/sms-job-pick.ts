import { splitSmsContacts } from "@/lib/jobs-app/temporary-contact";
import { tenantWorkDescription } from "@/lib/jobs-app/tenant-text";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { isSmsTestJob, smsIncludeTestJobs } from "@/lib/sms-job-statuses";
import { jobAddressNames, jobPropertyNames, platformSources } from "@/lib/platform/catalog";
import {
  checked,
  dataStatus,
  firstValue,
  notionId,
  plain,
  relationIds,
  selectName,
  type NotionPage,
} from "@/lib/platform/fields";
import { mapContact, mapCustomer, mapProperty } from "@/lib/platform/map";
import { queryDataSource, type FetchLike } from "@/lib/platform/notion";

export type SmsPick = {
  id: string;
  business: Business;
  title: string;
  address: string;
  status: string;
  vacant: boolean;
  tenantName: string;
  tenantPhone: string;
  pmName: string;
  pmPhone: string;
  brand: string;
  description?: string;
  tenants?: { name: string; phone: string }[];
  temporaryContacts?: { name: string; phone: string; note?: string }[];
  area?: string;
  time?: string;
  visits?: string;
};

const businesses: Business[] = ["emoro", "emporo"];

function rollupPlain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rollup = (value as { rollup?: unknown }).rollup;
  if (!rollup || typeof rollup !== "object") return plain(value);
  const array = (rollup as { array?: unknown }).array;
  if (!Array.isArray(array)) return "";
  return array
    .map((item) => plain(item))
    .filter(Boolean)
    .join(", ")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function descriptionText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rich = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(rich)) return "";
  return rich
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, 4000);
}

/** Jobs, contacts, and customers already read from Notion. No writes. */
export function smsPicksFromPages(input: {
  business: Business;
  jobs: NotionPage[];
  contacts: NotionPage[];
  customers: NotionPage[];
  properties: NotionPage[];
}): SmsPick[] {
  const contacts = input.contacts.map((page) => mapContact(input.business, page));
  const customers = new Map(input.customers.map((page) => {
    const customer = mapCustomer(input.business, page);
    return [customer.notionId, customer] as const;
  }));
  const properties = new Map(input.properties.map((page) => [mapProperty(input.business, page).notionId, mapProperty(input.business, page)]));
  const picks: SmsPick[] = [];
  for (const page of input.jobs) {
    const propertiesRow = page.properties ?? {};
    const id = notionId(page.id);
    const title = clip(plain(propertiesRow.Job), 120);
    if (!id || !title) continue;
    const propertyId = relationIds(firstValue(propertiesRow, jobPropertyNames))[0] ?? "";
    const rollup = clip(rollupPlain(firstValue(propertiesRow, jobAddressNames)), 200);
    const address = rollup || clip(properties.get(propertyId)?.address ?? "", 200);
    const linked = relationIds(propertiesRow.Contacts);
    const byId = new Map(contacts.map((contact) => [contact.notionId, contact]));
    const linkedPeople = linked.flatMap((contactId) => {
      const contact = byId.get(contactId);
      if (!contact || contact.placeholder !== null) return [];
      return [{ name: contact.name, phone: normalizePhone(contact.phone) ?? "", role: contact.role }];
    });
    const split = splitSmsContacts(linkedPeople);
    const tenants = split.tenants.map((person) => ({ name: clip(person.name, 80), phone: person.phone }));
    const temporaryContacts = split.temporaryContacts.map((person) => ({ name: clip(person.name, 80), phone: person.phone, note: person.note }));
    const tenant = tenants[0];
    const customerId = relationIds(propertiesRow.Customer)[0] ?? "";
    const customer = customerId ? customers.get(customerId) : undefined;
    const pmName = customer && customer.name !== "Customer" ? clip(customer.name, 80) : "";
    picks.push({
      id,
      business: input.business,
      title,
      address,
      status: clip(dataStatus(selectName(propertiesRow.Status)), 80),
      vacant: checked(propertiesRow["Vacant Collect Keys"]),
      tenantName: tenant?.name ?? "",
      tenantPhone: tenant?.phone ?? "",
      tenants,
      temporaryContacts,
      description: tenantWorkDescription(descriptionText(propertiesRow["Job Description"])),
      pmName,
      pmPhone: normalizePhone(customer?.phone ?? "") ?? "",
      brand: businessLabel(input.business),
    });
  }
  return picks;
}

export function sameSmsJob(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

export function findSmsPick(jobs: readonly SmsPick[], id: string): SmsPick | null {
  const key = id.trim();
  if (!key || key.length > 120) return null;
  return jobs.find((job) => sameSmsJob(job.id, key)) ?? null;
}

/** Address, tenant, title, or PM. Short queries return nothing. TEST jobs stay off production. */
export function searchSmsPicks(jobs: readonly SmsPick[], query: string, includeTest = smsIncludeTestJobs()): SmsPick[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2 || needle.length > 80) return [];
  const matches: SmsPick[] = [];
  for (const job of jobs) {
    if (!includeTest && (isSmsTestJob(job.title) || isSmsTestJob(job.address) || isSmsTestJob(job.tenantName))) continue;
    const names = [...(job.tenants ?? []), ...(job.temporaryContacts ?? [])].map((person) => person.name).join(" ");
    const hay = `${job.address} ${job.tenantName} ${names} ${job.title} ${job.pmName}`.toLowerCase();
    if (!hay.includes(needle)) continue;
    matches.push(job);
    if (matches.length >= 20) break;
  }
  return matches;
}

async function readBrand(business: Business, token: string, fetchImpl: FetchLike): Promise<SmsPick[]> {
  const ids = platformSources[business];
  const [jobs, contacts, customers, properties] = await Promise.all([
    queryDataSource(ids.jobs, `${business} jobs`, token, fetchImpl),
    queryDataSource(ids.contacts, `${business} contacts`, token, fetchImpl),
    queryDataSource(ids.customers, `${business} customers`, token, fetchImpl),
    queryDataSource(ids.properties, `${business} properties`, token, fetchImpl),
  ]);
  if (jobs.unreadable) throw new Error("jobs unreadable");
  return smsPicksFromPages({
    business,
    jobs: jobs.pages,
    contacts: contacts.pages,
    customers: customers.pages,
    properties: properties.pages,
  });
}

function parentSourceId(page: NotionPage): string {
  const parent = (page as { parent?: { data_source_id?: unknown; database_id?: unknown } }).parent;
  const value = parent?.data_source_id ?? parent?.database_id;
  return typeof value === "string" ? notionId(value) : "";
}

function businessForJobPage(page: NotionPage): Business | null {
  const source = parentSourceId(page);
  if (source === notionId(platformSources.emoro.jobs)) return "emoro";
  if (source === notionId(platformSources.emporo.jobs)) return "emporo";
  const properties = page.properties ?? {};
  if (properties["Address Rollup"] || properties["Properties (Plumbing)"]) return "emporo";
  if (properties.Job || properties["Property Address (rollup)"]) return "emoro";
  return null;
}

async function readNotionPage(id: string, token: string, fetchImpl: FetchLike): Promise<NotionPage | null> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "notion-version": "2025-09-03" },
    cache: "no-store",
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as NotionPage | null;
  return body && typeof body === "object" ? body : null;
}

/**
 * One job by page id, read from Notion itself. Dashes are optional.
 * This does not use the cached job list or the copy database.
 */
export async function readSmsPickById(id: string, token: string, fetchImpl: FetchLike = fetch): Promise<SmsPick | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(id)) {
    const { loadNeonJob } = await import("@/lib/platform/cutover/neon-jobs");
    const business = businessForJobPage({ id, properties: {} }) ?? "emoro";
    const job = await loadNeonJob(business, id) ?? await loadNeonJob(business === "emoro" ? "emporo" : "emoro", id);
    if (!job) return null;
    const split = splitSmsContacts(job.contacts.map((contact) => ({
      name: contact.name,
      phone: normalizePhone(contact.phone) ?? "",
      role: contact.role,
      note: contact.note,
    })));
    const tenant = job.contacts.find((contact) => contact.role === "tenant");
    return {
      id: job.jobId,
      business: job.business,
      title: job.title,
      address: job.address,
      status: job.status,
      vacant: job.vacant,
      tenantName: tenant?.name ?? "",
      tenantPhone: normalizePhone(tenant?.phone ?? "") ?? "",
      tenants: split.tenants,
      temporaryContacts: split.temporaryContacts,
      pmName: job.customer,
      pmPhone: job.pmPhone,
      brand: job.business === "emporo" ? "Emporo" : "Emoro",
      description: job.description,
    };
  }
  const pageId = notionId(id);
  const secret = token.trim();
  if (!pageId || pageId.length !== 32 || !secret) return null;
  const page = await readNotionPage(pageId, secret, fetchImpl);
  if (!page) return null;
  const business = businessForJobPage(page);
  if (!business) return null;
  const properties = page.properties ?? {};
  const contactIds = relationIds(properties.Contacts).slice(0, 8);
  const customerId = relationIds(properties.Customer)[0] ?? "";
  const propertyId = relationIds(firstValue(properties, jobPropertyNames))[0] ?? "";
  const [contacts, customer, property] = await Promise.all([
    Promise.all(contactIds.map((contactId) => readNotionPage(notionId(contactId), secret, fetchImpl))),
    customerId ? readNotionPage(notionId(customerId), secret, fetchImpl) : Promise.resolve(null),
    propertyId ? readNotionPage(notionId(propertyId), secret, fetchImpl) : Promise.resolve(null),
  ]);
  const pick = smsPicksFromPages({
    business,
    jobs: [{ ...page, id: page.id ?? pageId }],
    contacts: contacts.filter((item): item is NotionPage => Boolean(item)),
    customers: customer ? [customer] : [],
    properties: property ? [property] : [],
  })[0];
  return pick ?? null;
}

export async function readSmsPicks(token: string, fetchImpl: FetchLike = fetch): Promise<SmsPick[]> {
  const secret = token.trim();
  if (!secret) return [];
  const brands = await Promise.all(businesses.map((business) => readBrand(business, secret, fetchImpl)));
  return brands.flat();
}

