import { notionSentInvoiceProperties } from "@/lib/platform/invoices/sent-status";
import { invoiceDocProperty } from "@/lib/platform/real-switch";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";
import { invoiceTypeFromNotion, matchingUnsentDraft, notionDraftProperties, type NotionInvoiceRow } from "@/lib/platform/invoices/notion-draft";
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

/** The invoice page for this job, and the Doc ID already stored on it. An empty id means a copy is still allowed. */
export async function readNotionInvoiceDoc(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<{ pageId: string; docId: string }> {
  const jobId = input.jobId.replace(/-/g, "");
  if (!input.token || !jobId) return { pageId: "", docId: "" };
  const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${invoiceSources[input.business]}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ page_size: 5, filter: { property: "Job", relation: { contains: jobId } } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { pageId: "", docId: "" };
  const json = (await response.json()) as { results?: { id?: unknown; properties?: Record<string, unknown> }[] };
  const page = (json.results ?? []).find((item) => typeof item.id === "string" && item.id);
  if (!page || typeof page.id !== "string") return { pageId: "", docId: "" };
  return { pageId: page.id, docId: plain(page.properties?.[invoiceDocProperty(input.type)]) };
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
  issueDate: string;
  token: string;
  fetchImpl: typeof fetch;
  files?: { pdfUrl?: string; pdfId?: string; docId?: string };
  pageId?: string;
}): Promise<boolean> {
  const pageId = input.pageId || (await readNotionInvoiceDoc(input)).pageId;
  if (!pageId) return false;
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: notionSentInvoiceProperties(input.type, input.issueDate, input.files) }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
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
  };
}

/** Invoice pages already linked to this job. */
export async function listNotionInvoicesForJob(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow[]> {
  const jobId = input.jobId.replace(/-/g, "");
  if (!input.token || !jobId) return [];
  const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${invoiceSources[input.business]}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ page_size: 20, filter: { property: "Job", relation: { contains: jobId } } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return [];
  const json = (await response.json()) as { results?: { id?: unknown; properties?: Record<string, unknown> }[] };
  return (json.results ?? []).flatMap((page) => {
    const row = rowOf(page);
    return row ? [row] : [];
  });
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
