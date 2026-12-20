import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadJob } from "@/lib/jobs-app/job-record";
import { startingStatus } from "@/lib/jobs-app/new-job-setup";
import type { JobsResult } from "@/lib/jobs-app/types";
import type { NewJobResult } from "@/lib/jobs-app/types";
import type { Business } from "@/lib/jobs-app/types";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { jobContactState, notionId } from "@/lib/platform/fields";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { platformSources } from "@/lib/platform/catalog";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { saveJobLink } from "@/lib/platform/jobs/job-link";
import { recordStepSkip } from "@/lib/platform/jobs/step-marks";
import { replaceJobContacts, upsertContact, upsertJob, upsertProperty } from "@/lib/platform/store";
import {
  chooseTenantMatch,
  customerTitle,
  jobDescriptionText,
  makeJobTitle,
  nativeNewJobAllowed,
  phoneLookupValues,
  platformCopyFailure,
  readNativeNewJob,
  shouldCreateCustomer,
  tenantSelectName,
  type NativeNewJobInput,
  type NativeTenant,
} from "@/lib/platform/native-job/plan";

const notionVersion = "2025-09-03";

type FetchLike = typeof fetch;

type NotionPage = {
  id: string;
  url: string;
  email: string;
  title: string;
  createdAt: string;
};

type OpenDatabase = () => Promise<{ query: Query; branch: string } | null>;

const propertyRelation: Record<Business, string> = {
  emoro: "Property",
  emporo: "Properties (Plumbing)",
};

function token(): string {
  return process.env.NOTION_TOKEN?.trim() ?? "";
}

function headers(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
}

function titleValue(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: { plain_text?: string }[] }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => part.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
}

function emailValue(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const email = (value as { email?: unknown }).email;
  return typeof email === "string" ? email.trim() : "";
}

function pageOf(payload: unknown): NotionPage | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as { id?: unknown; url?: unknown; created_time?: unknown; properties?: Record<string, unknown> };
  const id = notionId(row.id);
  if (!id) return null;
  const properties = row.properties ?? {};
  return {
    id,
    url: typeof row.url === "string" ? row.url : "",
    email: emailValue(properties.Email),
    title: titleValue(properties.Address) || titleValue(properties.Customer) || titleValue(properties.Name) || titleValue(properties.Job),
    createdAt: typeof row.created_time === "string" ? row.created_time : "",
  };
}

function resultsOf(payload: unknown): NotionPage[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown[] }).results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((item) => {
    const page = pageOf(item);
    return page ? [page] : [];
  });
}

async function notion(
  path: string,
  body: unknown,
  method: "GET" | "POST" | "PATCH",
  fetchImpl: FetchLike,
  secret: string,
): Promise<{ ok: true; json: unknown } | { ok: false; status: number }> {
  const response = await fetchImpl(`https://api.notion.com/v1/${path}`, {
    method,
    headers: headers(secret),
    body: method === "GET" ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, status: response.status };
  return { ok: true, json };
}

function textProp(content: string): { title: { type: "text"; text: { content: string } }[] } {
  return { title: [{ type: "text", text: { content: content.slice(0, 200) || "Untitled" } }] };
}

function richProp(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const text = content.slice(0, 1900);
  return { rich_text: text ? [{ type: "text", text: { content: text } }] : [] };
}

async function querySource(sourceId: string, filter: unknown, fetchImpl: FetchLike, secret: string): Promise<NotionPage[] | null> {
  const posted = await notion(`data_sources/${sourceId}/query`, { page_size: 10, filter }, "POST", fetchImpl, secret);
  if (!posted.ok) return null;
  return resultsOf(posted.json);
}

async function createPage(sourceId: string, properties: Record<string, unknown>, fetchImpl: FetchLike, secret: string): Promise<NotionPage | null> {
  const posted = await notion("pages", { parent: { type: "data_source_id", data_source_id: sourceId }, properties }, "POST", fetchImpl, secret);
  if (!posted.ok) return null;
  return pageOf(posted.json);
}

async function findProperty(business: Business, address: string, fetchImpl: FetchLike, secret: string): Promise<NotionPage | null | "error"> {
  const pages = await querySource(platformSources[business].properties, {
    property: "Address",
    title: { equals: address },
  }, fetchImpl, secret);
  if (!pages) return "error";
  return pages.find((page) => page.title.toLowerCase() === address.toLowerCase()) ?? null;
}

async function findCustomer(business: Business, input: NativeNewJobInput, fetchImpl: FetchLike, secret: string): Promise<NotionPage | null | "error"> {
  if (input.customerId) {
    const loaded = await notion(`pages/${input.customerId}`, undefined, "GET", fetchImpl, secret);
    if (!loaded.ok) return "error";
    return pageOf(loaded.json);
  }
  const email = input.pmEmail.includes("@") ? input.pmEmail : "";
  const filter = email
    ? { property: "Email", email: { equals: email } }
    : { property: "Customer", title: { equals: customerTitle(input.pmAgency, input.pmName) } };
  const pages = await querySource(platformSources[business].customers, filter, fetchImpl, secret);
  if (!pages) return "error";
  return pages[0] ?? null;
}

function tenantFilter(tenant: NativeTenant): Record<string, unknown> | null {
  const phones = phoneLookupValues(tenant.phone).map((phone) => ({ property: "Phone", phone_number: { equals: phone } }));
  const email = tenant.email.includes("@") ? [{ property: "Email", email: { equals: tenant.email } }] : [];
  const match = [...phones, ...email];
  if (match.length === 0) return null;
  return {
    and: [
      { or: match },
      { or: [{ property: "Select", select: { equals: tenantSelectName() } }, { property: "Select", select: { is_empty: true } }] },
    ],
  };
}

async function ensureColumns(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/027_native_job.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
}

function fail(status: number, message: string): JobsResult<NewJobResult> {
  return { status, body: { ok: false, error: status === 400 ? "bad_request" : "upstream", message } };
}

export async function createNativeJob(
  form: FormData,
  deps: { fetchImpl?: FetchLike; env?: object; open?: OpenDatabase } = {},
): Promise<JobsResult<NewJobResult>> {
  const env = deps.env ?? process.env;
  if (!nativeNewJobAllowed(form, env)) {
    return fail(403, "Native new job is only for a TEST job, and only when it is switched on.");
  }
  const parsed = readNativeNewJob(form);
  if (!parsed.ok) return fail(400, parsed.message);
  const input = parsed.input;
  const secret = token();
  if (!secret) return fail(503, "The job record is not set up yet.");
  const open = deps.open ?? openBillingQuery;
  const opened = await open();
  if (!opened) return fail(503, "The platform database is not connected. Nothing was created.");
  if (opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return fail(503, "Refusing to write this database. Nothing was created.");
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const business = input.business;
  if (input.setup.parentJobId && input.setup.inheritParent !== false) {
    const parent = await loadJob(business, input.setup.parentJobId, fetchImpl).catch(() => null);
    if (parent?.ok) {
      const people = parent.job.contacts.filter((contact) => contact.role === "tenant");
      input.address = parent.job.address || input.address;
      if (people.length > 0) {
        input.tenants = people.map((person) => ({ name: person.name, phone: person.phone, email: person.email, role: "Tenant" as const }));
      }
      input.pmAgency = parent.job.customer || input.pmAgency;
      input.pmEmail = parent.job.pmEmail || input.pmEmail;
      input.pmPhone = parent.job.pmPhone || input.pmPhone;
    }
  }

  let propertyCreated = false;
  const existingProperty = await findProperty(business, input.address, fetchImpl, secret);
  if (existingProperty === "error") return fail(502, "The property could not be checked. Nothing was created.");
  let property = existingProperty;
  if (!property) {
    property = await createPage(platformSources[business].properties, { Address: textProp(input.address) }, fetchImpl, secret);
    propertyCreated = true;
  }
  if (!property) return fail(502, "The property could not be saved. Nothing else was created.");

  let customerCreated = false;
  let customer: NotionPage | null = null;
  if (shouldCreateCustomer(input)) {
    const existingCustomer = await findCustomer(business, input, fetchImpl, secret);
    if (existingCustomer === "error") return fail(502, "The customer could not be checked. Nothing else was created.");
    customer = existingCustomer;
    if (!customer && !input.customerId) {
      const title = customerTitle(input.pmAgency, input.pmName);
      const properties: Record<string, unknown> = { Customer: textProp(title) };
      if (input.pmAgency) properties.Company = richProp(input.pmAgency);
      if (input.pmEmail.includes("@")) properties.Email = { email: input.pmEmail };
      if (input.pmPhone) properties.Phone = { phone_number: input.pmPhone };
      customer = await createPage(platformSources[business].customers, properties, fetchImpl, secret);
      customerCreated = Boolean(customer);
    }
    if (!customer) return fail(502, "The customer could not be saved. The job was not created.");
  }

  const contacts: { page: NotionPage; tenant: NativeTenant; created: boolean }[] = [];
  let keptTypedName = false;
  for (const tenant of input.tenants) {
    const filter = tenantFilter(tenant);
    const found = filter ? await querySource(platformSources[business].contacts, filter, fetchImpl, secret) : [];
    if (found === null) return fail(502, "The tenant could not be checked. The job was not created.");
    let page: NotionPage | null = chooseTenantMatch(found, tenant.name);
    if (!page && found.length > 0 && tenant.name.trim()) keptTypedName = true;
    let created = false;
    if (!page) {
      const properties: Record<string, unknown> = {
        Name: textProp(tenant.name || tenantSelectName()),
        Select: { select: { name: tenantSelectName() } },
      };
      if (tenant.phone) properties.Phone = { phone_number: tenant.phone };
      if (tenant.email.includes("@")) properties.Email = { email: tenant.email };
      const made = await createPage(platformSources[business].contacts, properties, fetchImpl, secret);
      page = made;
      created = Boolean(made);
    } else if (tenant.email.includes("@") && !page.email) {
      const patched = await notion(`pages/${page.id}`, { properties: { Email: { email: tenant.email } } }, "PATCH", fetchImpl, secret);
      if (!patched.ok) return fail(502, "The tenant email could not be saved. The job was not created.");
      page = { ...page, email: tenant.email };
    }
    if (!page) return fail(502, "The tenant could not be saved. The job was not created.");
    if (contacts.some((row) => row.page.id === page.id)) continue;
    contacts.push({ page, tenant, created });
  }

  const voucherStatus = input.voucherCode ? "error" as const : "none" as const;
  const description = jobDescriptionText({
    description: input.description,
    notes: input.notes,
    hasImages: input.hasImages,
    voucherCode: input.voucherCode,
    voucherStatus,
  });
  // The job page matches Make 8699662. Tenants go on the job only. No Drive folder is created here:
  // that scenario does not create one, and a later visit uses the existing Job Photos parent without moving it.
  const title = makeJobTitle(input.tenants[0]?.name ?? "", input.address, input.description);
  const properties: Record<string, unknown> = {
    Job: textProp(title),
    Status: { select: { name: startingStatus(input.setup) } },
    [propertyRelation[business]]: { relation: [{ id: property.id }] },
    Contacts: { relation: contacts.map((row) => ({ id: row.page.id })) },
  };
  if (description) properties["Job Description"] = richProp(description);
  if (customer) properties.Customer = { relation: [{ id: customer.id }] };
  const job = await createPage(platformSources[business].jobs, properties, fetchImpl, secret);
  if (!job) return fail(502, "The job could not be saved.");

  try {
    await ensureColumns(opened.query);
    await upsertProperty(opened.query, { notionId: property.id, business, address: input.address, createdAt: "" });
    if (customer) {
      await upsertContact(opened.query, {
        notionId: customer.id,
        business,
        name: customer.title || customerTitle(input.pmAgency, input.pmName),
        phone: input.pmPhone,
        email: input.pmEmail,
        role: "customer",
        createdAt: "",
        jobIds: [],
        placeholder: null,
      });
      await opened.query(`UPDATE platform.contacts SET company = $2 WHERE notion_id = $1`, [customer.id, input.pmAgency || null]);
    }
    for (const row of contacts) {
      await upsertContact(opened.query, {
        notionId: row.page.id,
        business,
        name: row.tenant.name || tenantSelectName(),
        phone: row.tenant.phone,
        email: row.tenant.email,
        role: "tenant",
        createdAt: "",
        jobIds: [job.id],
        placeholder: null,
      });
    }
    await upsertJob(opened.query, {
      notionId: job.id,
      business,
      title,
      description,
      status: startingStatus(input.setup),
      priority: "",
      contactState: jobContactState(false, contacts.map((row) => ({ name: row.tenant.name, email: row.tenant.email }))),
      propertyId: property.id,
      customerId: customer?.id ?? "",
      scheduledAt: "",
      scheduledEnd: "",
      googleCalendarEventId: "",
      scheduledEmailSent: false,
      emailThreadId: "",
      scheduleContactName: "",
      scheduleContactPhone: "",
      scheduleRecipient: "",
      completedAt: "",
      departedAt: "",
      keyPickupOn: "",
      keysReturned: false,
      keysReturnedAt: "",
      keyEmailStatus: "",
      neighbourContacted: "",
      neighbourContactedAt: "",
      rework: false,
      introEmailStatus: "",
      addressUrl: "",
      totalCostIncGst: "",
      createdAt: job.createdAt || new Date().toISOString(),
      contactIds: contacts.map((row) => row.page.id),
      address: input.address,
      contactParty: input.setup.access === "landlord" ? "landlord" : "tenant",
      emergency: false,
    });
    await replaceJobContacts(opened.query, job.id, contacts.map((row) => ({ contactId: row.page.id, role: "tenant" as const })));
    await opened.query(
      `UPDATE platform.jobs SET work_order_number = $2, native_source = 'native', address = $3 WHERE notion_id = $1`,
      [job.id, input.workOrderNumber || null, input.address],
    );
    await saveJobLink({
      jobId: job.id,
      parentJobId: input.setup.parentJobId,
      jobType: input.setup.jobType,
      access: input.setup.access,
      neighbour: input.setup.neighbour,
    }).catch(() => undefined);
    if (input.setup.parentJobId && !input.setup.sendIntro) await recordStepSkip({ business, jobId: job.id, step: "intro" }).catch(() => undefined);
    if (input.setup.parentJobId && !input.setup.sendFirstSms) await recordStepSkip({ business, jobId: job.id, step: "sms" }).catch(() => undefined);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
    console.error("platform job copy failed", code || "error");
    return fail(502, platformCopyFailure);
  }

  const first = input.tenants[0];
  const second = input.tenants[1];
  const brand = business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
  return {
    status: 200,
    body: {
      ok: true,
      jobUrl: job.url || `https://www.notion.so/${job.id}`,
      jobId: job.id,
      jobTitle: title,
      brand,
      address: input.address,
      desc: input.description,
      tenant1: first?.name ?? "",
      phone1: first?.phone ?? "",
      email1: first?.email ?? "",
      tenant2: second?.name ?? "",
      phone2: second?.phone ?? "",
      pmName: input.pmName,
      pmAgency: input.pmAgency,
      pmEmail: input.pmEmail,
      pmPhone: input.pmPhone,
      workOrderNumber: input.workOrderNumber,
      description: input.description,
      tenants: input.tenants.map((row) => ({ name: row.name, phone: row.phone, email: row.email })),
      propertyCreated,
      customerCreated,
      contact1Created: contacts[0]?.created ?? false,
      keptTypedName,
      voucherStatus,
      voucherCode: input.voucherCode,
      voucherValue: "",
      voucherMessage: input.voucherCode ? "The voucher was not applied. Use Apply voucher on this job." : "",
      voucherBusiness: "",
      voucherRedeemedDate: "",
    },
  };
}
