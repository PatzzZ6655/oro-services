import { notionSentInvoiceProperties } from "@/lib/platform/invoices/sent-status";
import { invoiceDocProperty } from "@/lib/platform/real-switch";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";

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
}): Promise<boolean> {
  const found = await readNotionInvoiceDoc(input);
  if (!found.pageId) return false;
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${found.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: notionSentInvoiceProperties(input.type, input.issueDate) }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}
