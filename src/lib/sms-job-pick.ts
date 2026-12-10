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
    const tenants: { name: string; phone: string }[] = [];
    for (const contactId of linked) {
      const contact = byId.get(contactId);
      const phone = normalizePhone(contact?.phone ?? "");
      if (!contact || contact.role !== "tenant" || contact.placeholder !== null || !phone) continue;
      if (tenants.some((person) => person.phone === phone)) continue;
      tenants.push({ name: clip(contact.name, 80), phone });
    }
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
      description: descriptionText(propertiesRow["Job Description"]),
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
    const names = (job.tenants ?? []).map((person) => person.name).join(" ");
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

export async function readSmsPicks(token: string, fetchImpl: FetchLike = fetch): Promise<SmsPick[]> {
  const secret = token.trim();
  if (!secret) return [];
  const brands = await Promise.all(businesses.map((business) => readBrand(business, secret, fetchImpl)));
  return brands.flat();
}

