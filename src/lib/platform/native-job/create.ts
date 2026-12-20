import { loadJob } from "@/lib/jobs-app/job-record";
import { startingStatus } from "@/lib/jobs-app/new-job-setup";
import type { JobsResult } from "@/lib/jobs-app/types";
import type { NewJobResult } from "@/lib/jobs-app/types";
import type { Business } from "@/lib/jobs-app/types";
import type { Query } from "@/lib/jobs/queries";
import { jobContactState } from "@/lib/platform/fields";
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
  matchScannedCustomer,
  nativeNewJobAllowed,
  platformCopyFailure,
  readNativeNewJob,
  shouldLookUpCustomer,
  tenantSelectName,
  type CustomerRecord,
  type NativeTenant,
} from "@/lib/platform/native-job/plan";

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

function textProp(content: string): { title: { type: "text"; text: { content: string } }[] } {
  return { title: [{ type: "text", text: { content: content.slice(0, 200) || "Untitled" } }] };
}

function richProp(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const text = content.slice(0, 1900);
  return { rich_text: text ? [{ type: "text", text: { content: text } }] : [] };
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
  const open = deps.open ?? openBillingQuery;
  const opened = await open();
  if (!opened) return fail(503, "The platform database is not connected. Nothing was created.");
  if (opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return fail(503, "Refusing to write this database. Nothing was created.");
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const business = input.business;
  const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
  const pendingBackups: Parameters<typeof enqueueNotionBackup>[0][] = [];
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

  let customerCreated = false;
  let customer: NotionPage | null = null;
  if (shouldLookUpCustomer(input)) {
    const title = customerTitle(input.pmAgency, input.pmName);
    const loaded = await opened.query<{ notion_id: string; name: string | null; phone: string | null; email: string | null; company: string | null }>(
      `SELECT notion_id, name, phone, email, company FROM platform.contacts WHERE business = $1 AND role = 'customer'`,
      [business],
    ).catch(() => null);
    const rows = loaded ?? await opened.query<{ notion_id: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT notion_id, name, phone, email FROM platform.contacts WHERE business = $1 AND role = 'customer'`,
      [business],
    ).catch(() => []);
    const customers: CustomerRecord[] = rows.map((row) => ({
      id: row.notion_id,
      name: row.name ?? "",
      phone: row.phone ?? "",
      email: row.email ?? "",
      company: "company" in row && typeof row.company === "string" ? row.company : "",
    }));
    const match = matchScannedCustomer(customers, input.addNewCustomer ? { ...input, customerId: "" } : input);
    if (match.status === "missing-id") return fail(400, "Choose the customer before creating the job.");
    if (match.status === "matched") {
      customer = { id: match.customer.id, url: "", email: match.customer.email, title: match.customer.name || title, createdAt: "" };
    } else if (input.addNewCustomer && (match.status === "none" || match.status === "ambiguous")) {
      if (!input.pmName && !input.pmAgency && !input.pmPhone && !input.pmEmail.includes("@")) {
        return fail(400, "Enter the customer details before creating the job.");
      }
      const customerId = crypto.randomUUID();
      const properties: Record<string, unknown> = { Customer: textProp(title) };
      if (input.pmAgency) properties.Company = richProp(input.pmAgency);
      if (input.pmEmail.includes("@")) properties.Email = { email: input.pmEmail };
      if (input.pmPhone) properties.Phone = { phone_number: input.pmPhone };
      customer = { id: customerId, url: "", email: input.pmEmail, title, createdAt: new Date().toISOString() };
      customerCreated = true;
      pendingBackups.push({
        kind: "contact",
        business,
        notionId: customerId,
        payload: { create: { dataSourceId: platformSources[business].customers, localId: customerId, properties } },
        subject: { title, address: input.address, phone: input.tenants[0]?.phone ?? "", createdAt: new Date().toISOString() },
        query: opened.query,
      });
    } else {
      return fail(400, match.status === "ambiguous"
        ? "More than one existing customer matches. Choose the customer."
        : "Choose the customer before creating the job.");
    }
  }

  let propertyCreated = false;
  const existingProperty = await opened.query<{ notion_id: string; address: string | null }>(
    `SELECT notion_id, address FROM platform.properties WHERE business = $1 AND lower(coalesce(address, '')) = lower($2) LIMIT 1`,
    [business, input.address],
  ).catch(() => []);
  let property: NotionPage | null = existingProperty[0]
    ? { id: existingProperty[0].notion_id, url: "", email: "", title: existingProperty[0].address ?? input.address, createdAt: "" }
    : null;
  if (!property) {
    const propertyId = crypto.randomUUID();
    property = { id: propertyId, url: "", email: "", title: input.address, createdAt: new Date().toISOString() };
    propertyCreated = true;
    pendingBackups.push({
      kind: "job",
      business,
      notionId: propertyId,
      payload: { create: { dataSourceId: platformSources[business].properties, localId: propertyId, properties: { Address: textProp(input.address) } } },
      subject: { title: input.address, address: input.address, phone: input.tenants[0]?.phone ?? "", createdAt: new Date().toISOString() },
      query: opened.query,
    });
  }

  const contacts: { page: NotionPage; tenant: NativeTenant; created: boolean }[] = [];
  let keptTypedName = false;
  for (const tenant of input.tenants) {
    const found = await opened.query<{ notion_id: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT notion_id, name, phone, email FROM platform.contacts
       WHERE business = $1 AND role = 'tenant' AND (
         ($2 <> '' AND phone = $2) OR ($3 <> '' AND lower(coalesce(email, '')) = lower($3))
       )`,
      [business, tenant.phone, tenant.email.includes("@") ? tenant.email : ""],
    ).catch(() => []);
    const pages = found.map((row) => ({ id: row.notion_id, url: "", email: row.email ?? "", title: row.name ?? "", createdAt: "" }));
    let page: NotionPage | null = chooseTenantMatch(pages, tenant.name);
    if (!page && pages.length > 0 && tenant.name.trim()) keptTypedName = true;
    let created = false;
    if (!page) {
      const contactId = crypto.randomUUID();
      const properties: Record<string, unknown> = {
        Name: textProp(tenant.name || tenantSelectName()),
        Select: { select: { name: tenantSelectName() } },
      };
      if (tenant.phone) properties.Phone = { phone_number: tenant.phone };
      if (tenant.email.includes("@")) properties.Email = { email: tenant.email };
      page = { id: contactId, url: "", email: tenant.email, title: tenant.name, createdAt: new Date().toISOString() };
      created = true;
      pendingBackups.push({
        kind: "contact",
        business,
        notionId: contactId,
        payload: { create: { dataSourceId: platformSources[business].contacts, localId: contactId, properties } },
        subject: { title: tenant.name, address: input.address, phone: tenant.phone, createdAt: new Date().toISOString() },
        query: opened.query,
      });
    } else if (tenant.email.includes("@") && !page.email) {
      await opened.query(`UPDATE platform.contacts SET email = $2 WHERE notion_id = $1`, [page.id, tenant.email]).catch(() => undefined);
      pendingBackups.push({
        kind: "contact",
        business,
        notionId: page.id,
        payload: { properties: { Email: { email: tenant.email } } },
        subject: { title: tenant.name, address: input.address, phone: tenant.phone, createdAt: new Date().toISOString() },
        query: opened.query,
      });
      page = { ...page, email: tenant.email };
    }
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
  const jobId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const job: NotionPage = { id: jobId, url: `/jobs/job/${jobId}`, email: "", title, createdAt };
  pendingBackups.push({
    kind: "job",
    business,
    notionId: jobId,
    payload: { create: { dataSourceId: platformSources[business].jobs, localId: jobId, properties }, title, address: input.address },
    subject: { title, address: input.address, phone: input.tenants[0]?.phone ?? "", createdAt },
    query: opened.query,
  });

  try {
    await upsertProperty(opened.query, { notionId: property.id, business, address: input.address, createdAt: "" });
    if (customer && customerCreated) {
      await upsertContact(opened.query, {
        notionId: customer.id,
        business,
        name: customer.title || customerTitle(input.pmAgency, input.pmName),
        phone: input.pmPhone,
        email: input.pmEmail,
        role: "customer",
        createdAt: customer.createdAt,
        jobIds: [],
        placeholder: null,
      });
      if (input.pmAgency) await opened.query(`UPDATE platform.contacts SET company = $2 WHERE notion_id = $1`, [customer.id, input.pmAgency]);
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
  for (const backup of pendingBackups) await enqueueNotionBackup(backup);

  const first = input.tenants[0];
  const second = input.tenants[1];
  const brand = business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
  return {
    status: 200,
    body: {
      ok: true,
      jobUrl: job.url || `/jobs/job/${job.id}`,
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
