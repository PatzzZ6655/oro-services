import { notionSentInvoiceProperties } from "@/lib/platform/invoices/sent-status";
import { invoiceDocProperty } from "@/lib/platform/real-switch";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";
import { invoicePageForNumber, invoicePdfFields, invoiceTypeFromNotion, matchingUnsentDraft, notionDraftProperties, type NotionInvoiceRow } from "@/lib/platform/invoices/notion-draft";
import { platformSources } from "@/lib/platform/catalog";

const notionVersion = "2025-09-03";

const invoiceSources = {
  emoro: "51b12b54-f7c5-4609-9448-536d94d98780",
  emporo: "d4e91037-f9ca-82ce-891a-87e75d0b6490",
} as const;

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const parts = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(parts)) return "";
  return parts.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join("").trim();
}

/** The Doc ID on the invoice page with this number. A different invoice on the job is ignored. */
export async function readNotionInvoiceDoc(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<{ pageId: string; docId: string }> {
  const rows = await queryNotionInvoicePages(input);
  if (!rows) return { pageId: "", docId: "" };
  const found = invoicePageForNumber(rows, input.number);
  if (!("page" in found)) return { pageId: "", docId: "" };
  return { pageId: found.page.pageId, docId: found.page.docId };
}

/** Writes one Doc ID back onto the Notion invoice. It does not copy a template. */
export async function writeNotionInvoiceDoc(input: {
  pageId: string;
  type: string;
  docId: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  if (!input.token || !input.pageId || !input.docId.trim()) return false;
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${input.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: { [invoiceDocProperty(input.type)]: { rich_text: [{ text: { content: input.docId.trim() } }] } } }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

/**
 * Writes the sent status and the issue date. Reminder Date is Issue Date plus 45 days
 * in Notion, so it is not patched. reminder send is left as it is.
 */
export async function writeNotionInvoiceSent(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  issueDate: string;
  token: string;
  fetchImpl: typeof fetch;
  files?: { pdfUrl?: string; pdfId?: string; docId?: string };
}): Promise<{ ok: boolean; pageId: string; created: boolean; message: string }> {
  const failed = (message: string) => ({ ok: false, pageId: "", created: false, message });
  if (!input.token) return failed("Notion is not connected. The invoice page was not updated.");
  const rows = await queryNotionInvoicePages(input);
  if (!rows) return failed("The invoice page could not be read. Nothing else was written.");
  const found = invoicePageForNumber(rows, input.number);
  if ("error" in found) return failed(found.error);
  let pageId = "page" in found ? found.page.pageId : "";
  let created = false;
  if (!pageId) {
    pageId = await ensureNotionInvoiceDraft({
      business: input.business,
      jobId: input.jobId,
      type: input.type,
      number: input.number,
      docId: input.files?.docId ?? "",
      amountEx: "",
      pageId: "",
      token: input.token,
      fetchImpl: input.fetchImpl,
    });
    created = true;
    if (!pageId) return failed("The invoice page could not be created. Nothing else was written.");
  }
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: notionSentInvoiceProperties(input.type, input.issueDate, input.files) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { ok: false, pageId, created, message: "The invoice page was not updated." };
  return { ok: true, pageId, created, message: "" };
}

function titleOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join("").trim();
}

function selectOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: unknown }).select;
  if (!select || typeof select !== "object") return "";
  const name = (select as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

function relationOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return "";
  const first = relation[0];
  return first && typeof first === "object" && typeof (first as { id?: unknown }).id === "string" ? (first as { id: string }).id : "";
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function rowOf(page: { id?: unknown; properties?: Record<string, unknown> }): NotionInvoiceRow | null {
  if (typeof page.id !== "string" || !page.id) return null;
  const properties = page.properties ?? {};
  const invoiceType = invoiceTypeFromNotion(selectOf(properties["Invoice Type"]));
  return {
    pageId: page.id,
    number: titleOf(properties["Invoice ID"]),
    status: selectOf(properties.Status),
    invoiceType,
    docId: plain(properties[invoiceDocProperty(invoiceType)]),
    pdfId: plain(properties[invoicePdfFields(invoiceType).id]),
    paidDate: dateStart(properties["Paid Date"]),
  };
}

type InvoicePageQuery = {
  business: InvoiceBusiness;
  jobId: string;
  token: string;
  fetchImpl: typeof fetch;
};

/** Every invoice page linked to this job. Null means the read failed, so nothing is guessed. */
async function queryNotionInvoicePages(input: InvoicePageQuery): Promise<NotionInvoiceRow[] | null> {
  const jobId = input.jobId.replace(/-/g, "");
  if (!input.token || !jobId) return [];
  const pages: NotionInvoiceRow[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page += 1) {
    const body: Record<string, unknown> = { page_size: 100, filter: { property: "Job", relation: { contains: jobId } } };
    if (cursor) body.start_cursor = cursor;
    const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${invoiceSources[input.business]}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { results?: { id?: unknown; properties?: Record<string, unknown> }[]; has_more?: unknown; next_cursor?: unknown };
    pages.push(...(json.results ?? []).flatMap((item) => {
      const row = rowOf(item);
      return row ? [row] : [];
    }));
    if (json.has_more !== true || typeof json.next_cursor !== "string" || !json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return pages;
}

/** Invoice pages already linked to this job. */
export async function listNotionInvoicesForJob(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow[]> {
  return (await queryNotionInvoicePages(input)) ?? [];
}

export async function findNotionInvoiceDraft(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow | null> {
  const rows = await listNotionInvoicesForJob(input);
  return matchingUnsentDraft(rows, input.type || "general");
}

async function readJobInvoiceLinks(jobId: string, token: string, fetchImpl: typeof fetch): Promise<{ customerId: string; propertyId: string }> {
  if (!token || !jobId.trim()) return { customerId: "", propertyId: "" };
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { customerId: "", propertyId: "" };
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  const properties = json.properties ?? {};
  return {
    customerId: relationOf(properties.Customer),
    propertyId: relationOf(properties.Property) || relationOf(properties["Properties (Plumbing)"]),
  };
}

/** Creates the invoice page as Draft, or writes the Doc ID onto the draft that is already there. */
export async function ensureNotionInvoiceDraft(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  docId: string;
  amountEx: string;
  pageId: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  if (!input.token || !input.number.trim()) return "";
  if (input.pageId) {
    if (!input.docId.trim()) return input.pageId;
    const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${input.pageId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ properties: { [invoiceDocProperty(input.type)]: { rich_text: [{ type: "text", text: { content: input.docId.trim() } }] } } }),
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok ? input.pageId : "";
  }
  const links = await readJobInvoiceLinks(input.jobId, input.token, input.fetchImpl);
  const response = await input.fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: platformSources[input.business].invoices },
      properties: notionDraftProperties({
        number: input.number,
        jobId: input.jobId,
        type: input.type,
        docId: input.docId,
        amountEx: input.amountEx,
        customerId: links.customerId,
        propertyId: links.propertyId,
      }),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { id?: unknown };
  return typeof json.id === "string" ? json.id : "";
}
