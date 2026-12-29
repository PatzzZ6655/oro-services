import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { platformSources } from "@/lib/platform/catalog";
import { queryDataSource, type FetchLike } from "@/lib/platform/notion";
import { mapContact, mapCustomer, mapInvoice, mapJob, mapProperty, mapQuote, mapWarranty, type MappedContact, type MappedJob } from "@/lib/platform/map";
import { reconcile, reportText, type BusinessSnapshot, type KeyRow, type ReconcileReport } from "@/lib/platform/reconcile";
import {
  applyPlatformSchema,
  applyShadowFieldSchema,
  replaceDocuments,
  replaceInvoiceDocuments,
  replaceJobContacts,
  upsertContact,
  upsertInvoice,
  upsertJob,
  upsertProperty,
  upsertQuote,
  upsertWarranty,
} from "@/lib/platform/store";
import { compactNotionId, loadNativeBackupPages } from "@/lib/platform/cutover/native-copy";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

const businesses: Business[] = ["emoro", "emporo"];

function known(ids: Set<string>, id: string): string {
  return id && ids.has(id) ? id : "";
}

function rows(items: { id: string; fields: Record<string, string> }[]): KeyRow[] {
  return items.map((item) => ({ id: item.id, fields: item.fields }));
}

function textCell(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function dayCell(value: unknown): string {
  return textCell(value).slice(0, 10);
}

export async function copyPlatform(input: {
  query: Query;
  token: string;
  fetchImpl?: FetchLike;
  businesses?: Business[];
  sql?: string;
}): Promise<{ report: ReconcileReport; text: string }> {
  await applyPlatformSchema(input.query, input.sql);
  await applyShadowFieldSchema(input.query);
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const selected = input.businesses ?? businesses;
  const snapshots: BusinessSnapshot[] = [];
  for (const business of selected) {
    snapshots.push(await copyBusiness(input.query, business, input.token, fetchImpl));
  }
  const neon = await readNeon(input.query, selected);
  const report = reconcile(snapshots, neon);
  return { report, text: reportText(report) };
}

async function copyBusiness(query: Query, business: Business, token: string, fetchImpl: FetchLike): Promise<BusinessSnapshot> {
  const sources = platformSources[business];
  const names = ["properties", "customers", "contacts", "jobs", "quotes", "invoices", "warranties"] as const;
  const loaded = await Promise.all(names.map(async (name) => {
    const read = await queryDataSource(sources[name], name, token, fetchImpl);
    return { name, ...read };
  }));
  const pages = Object.fromEntries(loaded.map((item) => [item.name, item.pages])) as Record<(typeof names)[number], typeof loaded[number]["pages"]>;
  const unreadable = loaded.filter((item) => item.unreadable).map((item) => item.name);
  const propertyPages = pages.properties;
  const customerPages = pages.customers;
  const contactPages = pages.contacts;
  const jobPages = pages.jobs;
  const quotePages = pages.quotes;
  const invoicePages = pages.invoices;
  const warrantyPages = pages.warranties;

  const properties = propertyPages.map((page) => mapProperty(business, page));
  const customers = customerPages.map((page) => mapCustomer(business, page));
  const contacts = contactPages.map((page) => mapContact(business, page));
  const people = [...customers, ...contacts];
  const jobs = jobPages.map((page) => mapJob(business, page, contacts));
  const quotes = quotePages.map((page) => mapQuote(business, page));
  const invoices = invoicePages.map((page) => mapInvoice(business, page));
  const warranties = warrantyPages.map((page) => mapWarranty(business, page));

  const propertyIds = new Set(properties.map((row) => row.notionId));
  const contactIds = new Set<string>();
  for (const row of properties) await upsertProperty(query, row);
  for (const row of customers) {
    await upsertContact(query, row);
    contactIds.add(row.notionId);
  }
  const keptContacts = contacts.filter((row) => row.placeholder === null);
  for (const row of keptContacts) {
    await upsertContact(query, row);
    contactIds.add(row.notionId);
  }

  const contactById = new Map<string, MappedContact>(people.map((row) => [row.notionId, row]));
  const backupPages = await loadNativeBackupPages(query);
  for (const job of jobs) {
    if (backupPages.has(compactNotionId(job.notionId))) continue;
    job.propertyId = known(propertyIds, job.propertyId);
    job.customerId = known(contactIds, job.customerId);
    job.contactIds = job.contactIds.filter((id) => contactIds.has(id));
    await upsertJob(query, job);
    await replaceJobContacts(query, job.notionId, linksFor(job, contactById));
  }
  const jobIds = new Set(jobs.map((row) => row.notionId));
  for (const quote of quotes) {
    quote.jobId = known(jobIds, quote.jobId);
    quote.propertyId = known(propertyIds, quote.propertyId);
    quote.customerId = known(contactIds, quote.customerId);
    await upsertQuote(query, quote);
    await replaceDocuments(query, "quote", quote.notionId, quote.documents);
  }
  const copiedInvoices: typeof invoices = [];
  for (const invoice of invoices) {
    invoice.jobId = known(jobIds, invoice.jobId);
    invoice.propertyId = known(propertyIds, invoice.propertyId);
    invoice.customerId = known(contactIds, invoice.customerId);
    const written = await runQueryTransaction(query, async (tx) => {
      const result = await upsertInvoice(tx, invoice);
      if (result.action === "keep" || !result.ok) return result;
      await replaceInvoiceDocuments(tx, invoice.business, result.notionId, invoice.documents.map((document) => ({
        ...document,
        parentId: result.notionId,
      })));
      return result;
    });
    if (written.action === "keep" || !written.ok) continue;
    copiedInvoices.push({ ...invoice, notionId: written.notionId });
  }
  for (const warranty of warranties) {
    warranty.jobId = known(jobIds, warranty.jobId);
    await upsertWarranty(query, warranty);
    await replaceDocuments(query, "warranty", warranty.notionId, warranty.documents);
  }

  const addressById = new Map(properties.map((row) => [row.notionId, row.address]));
  const documents = [...quotes.flatMap((row) => row.documents), ...copiedInvoices.flatMap((row) => row.documents), ...warranties.flatMap((row) => row.documents)];
  return {
    business,
    skippedPlaceholders: contacts.length - keptContacts.length,
    properties: snapshot(properties.length, properties.length, rows(properties.map((row) => ({ id: row.notionId, fields: { address: row.address } })))),
    contacts: snapshot(contacts.length + customers.length, keptContacts.length + customers.length, rows([...customers, ...keptContacts].map((row) => ({
      id: row.notionId,
      fields: { name: row.name, phone: row.phone, email: row.email, role: row.role },
    })))),
    jobs: snapshot(jobs.length, jobs.length, rows(jobs.map((row) => ({
      id: row.notionId,
      fields: { title: row.title, status: row.status, contactState: row.contactState, propertyId: row.propertyId, address: addressById.get(row.propertyId) ?? row.address, introEmailStatus: row.introEmailStatus },
    })))),
    quotes: snapshot(quotes.length, quotes.length, rows(quotes.map((row) => ({
      id: row.notionId,
      fields: { quoteNumber: row.quoteNumber, status: row.status, issueDate: row.issueDate, quotedAmount: row.quotedAmountExGst },
    })))),
    invoices: snapshot(invoices.length, copiedInvoices.length, rows(copiedInvoices.map((row) => ({
      id: row.notionId,
      fields: { invoiceNumber: row.invoiceNumber, status: row.status, invoiceType: row.invoiceType, issueDate: row.issueDate, amount: row.amountExGst, reminderSend: row.reminderSend ? "true" : "false", pmEmail: row.pmEmail },
    })))),
    warranties: snapshot(warranties.length, warranties.length, rows(warranties.map((row) => ({
      id: row.notionId,
      fields: { warrantyNumber: row.warrantyNumber, status: row.status, aftercareStage: row.aftercareStage, startDate: row.startDate },
    })))),
    documents: snapshot(documents.length, documents.length, rows(documents.map((row) => ({
      id: row.id,
      fields: { label: row.label, externalId: row.externalId, url: row.url },
    })))),
    warrantiesDetail: warranties,
    unreadable,
  };
}

function linksFor(job: MappedJob, contacts: Map<string, MappedContact>): { contactId: string; role: string }[] {
  const links = job.contactIds.map((contactId) => ({ contactId, role: contacts.get(contactId)?.role ?? "tenant" }));
  if (job.customerId) links.push({ contactId: job.customerId, role: "customer" });
  const seen = new Set<string>();
  return links.filter((link) => {
    if (seen.has(link.contactId)) return false;
    seen.add(link.contactId);
    return true;
  });
}

function snapshot(notion: number, copied: number, rows: KeyRow[]): BusinessSnapshot["jobs"] {
  return { notion, copied, neon: copied, rows };
}

async function readNeon(query: Query, selected: Business[]): Promise<Record<string, BusinessSnapshot>> {
  const out: Record<string, BusinessSnapshot> = {};
  for (const business of selected) {
    const [properties, contacts, jobs, quotes, invoices, warranties, documents] = await Promise.all([
      query<{ notion_id: string; address: string }>(`SELECT notion_id, address FROM platform.properties WHERE business = $1`, [business]),
      query<{ notion_id: string; name: string; phone: string | null; email: string | null; role: string }>(`SELECT notion_id, name, phone, email, role FROM platform.contacts WHERE business = $1`, [business]),
      query<{ notion_id: string; title: string; status: string | null; contact_state: string; property_id: string | null; address: string | null; intro_email_status: string | null }>(
        `SELECT j.notion_id, j.title, j.status, j.contact_state, j.property_id, p.address, j.intro_email_status
         FROM platform.jobs j LEFT JOIN platform.properties p ON p.notion_id = j.property_id
         WHERE j.business = $1 AND coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emporo'`,
        [business],
      ),
      query<{ notion_id: string; quote_number: string; status: string | null; issue_date: unknown; quoted_amount_ex_gst: unknown }>(
        `SELECT notion_id, quote_number, status, issue_date, quoted_amount_ex_gst FROM platform.quotes WHERE business = $1`,
        [business],
      ),
      query<{ notion_id: string; invoice_number: string; status: string | null; invoice_type: string | null; issue_date: unknown; amount_ex_gst: unknown; reminder_send: boolean | null; pm_email: string | null }>(
        `SELECT notion_id, invoice_number, status, invoice_type, issue_date, amount_ex_gst, reminder_send, pm_email FROM platform.invoices WHERE business = $1 AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`,
        [business],
      ),
      query<{ notion_id: string; warranty_number: string; status: string | null; aftercare_stage: string | null; start_date: unknown }>(
        `SELECT notion_id, warranty_number, status, aftercare_stage, start_date FROM platform.warranties WHERE business = $1`,
        [business],
      ),
      query<{ id: string; label: string; external_id: string | null; url: string | null }>(
        `SELECT id, label, external_id, url FROM platform.documents WHERE business = $1`,
        [business],
      ),
    ]);
    const entity = (list: KeyRow[]): BusinessSnapshot["jobs"] => ({ notion: list.length, copied: list.length, neon: list.length, rows: list });
    out[business] = {
      business,
      skippedPlaceholders: 0,
      properties: entity(properties.map((row) => ({ id: row.notion_id, fields: { address: row.address } }))),
      contacts: entity(contacts.map((row) => ({ id: row.notion_id, fields: { name: row.name, phone: row.phone ?? "", email: row.email ?? "", role: row.role } }))),
      jobs: entity(jobs.map((row) => ({ id: row.notion_id, fields: { title: row.title, status: row.status ?? "", contactState: row.contact_state, propertyId: row.property_id ?? "", address: row.address ?? "", introEmailStatus: row.intro_email_status ?? "" } }))),
      quotes: entity(quotes.map((row) => ({ id: row.notion_id, fields: { quoteNumber: row.quote_number, status: row.status ?? "", issueDate: dayCell(row.issue_date), quotedAmount: textCell(row.quoted_amount_ex_gst) } }))),
      invoices: entity(invoices.map((row) => ({ id: row.notion_id, fields: { invoiceNumber: row.invoice_number, status: row.status ?? "", invoiceType: row.invoice_type ?? "", issueDate: dayCell(row.issue_date), amount: textCell(row.amount_ex_gst), reminderSend: row.reminder_send ? "true" : "false", pmEmail: row.pm_email ?? "" } }))),
      warranties: entity(warranties.map((row) => ({ id: row.notion_id, fields: { warrantyNumber: row.warranty_number, status: row.status ?? "", aftercareStage: row.aftercare_stage ?? "", startDate: dayCell(row.start_date) } }))),
      documents: entity(documents.map((row) => ({ id: row.id, fields: { label: row.label, externalId: row.external_id ?? "", url: row.url ?? "" } }))),
      warrantiesDetail: [],
      unreadable: [],
    };
  }
  return out;
}
