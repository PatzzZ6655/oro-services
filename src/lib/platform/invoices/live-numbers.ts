import { draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";
import { receivedInvoiceFolder, recentInvoiceFolder } from "@/lib/platform/drive/quote-pdf";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { ownedDocumentNumbers } from "@/lib/platform/cutover/owned-document-numbers";
import { testBranchId } from "@/lib/platform/automations/types";

export const invoiceScanFailure = "Couldn't check existing invoice numbers. Nothing was copied. Try again.";

const notionVersion = "2025-09-03";
const invoices = {
  emoro: "51b12b54-f7c5-4609-9448-536d94d98780",
  emporo: "d4e91037-f9ca-82ce-891a-87e75d0b6490",
} as const;

function folders(business: InvoiceBusiness): string[] {
  return [draftInvoiceFolder[business], recentInvoiceFolder[business], receivedInvoiceFolder[business]];
}

function titleOf(properties: Record<string, unknown> | undefined): string {
  const title = properties?.["Invoice ID"];
  if (!title || typeof title !== "object") return "";
  const parts = (title as { title?: unknown }).title;
  if (!Array.isArray(parts)) return "";
  return parts.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join("");
}

async function driveNames(token: string, folderId: string, fetchImpl: typeof fetch): Promise<string[]> {
  const names: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 8; page += 1) {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "nextPageToken,files(name)",
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(invoiceScanFailure);
    const json = (await response.json()) as { files?: { name?: unknown }[]; nextPageToken?: unknown };
    for (const file of json.files ?? []) {
      if (typeof file.name === "string") names.push(file.name);
    }
    pageToken = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
    if (!pageToken) break;
  }
  return names;
}

async function notionNames(secret: string, source: string, fetchImpl: typeof fetch): Promise<string[]> {
  const names: string[] = [];
  let cursor = "";
  for (let page = 0; page < 8; page += 1) {
    const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ page_size: 100, sorts: [{ timestamp: "created_time", direction: "descending" }], ...(cursor ? { start_cursor: cursor } : {}) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(invoiceScanFailure);
    const json = (await response.json()) as { results?: { properties?: Record<string, unknown> }[]; has_more?: unknown; next_cursor?: unknown };
    for (const row of json.results ?? []) names.push(titleOf(row.properties));
    if (json.has_more !== true || typeof json.next_cursor !== "string") break;
    cursor = json.next_cursor;
  }
  return names;
}

/** Notion invoice titles, plus Drive names when a token is present. A Notion read error refuses the scan. */
export async function invoiceNumberTexts(input: { business: InvoiceBusiness; driveToken?: string | null; fetchImpl?: typeof fetch }): Promise<string[]> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let names:string[] = [];
  if (neonOnlyOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened || opened.branch!==testBranchId) throw new Error(invoiceScanFailure);
    names = await ownedDocumentNumbers(opened.query,input.business,"invoice");
  } else {
    const notion = process.env.NOTION_TOKEN?.trim() ?? "";
    if (!notion) throw new Error(invoiceScanFailure);
    names = await notionNames(notion, invoices[input.business], fetchImpl);
  }
  if (neonPrimaryOn() && !neonOnlyOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    const rows = opened
      ? await opened.query<{ invoice_number: string | null }>(`SELECT invoice_number FROM platform.invoices WHERE business = $1 AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`, [input.business]).catch(() => [])
      : [];
    for (const row of rows) if (row.invoice_number) names.push(row.invoice_number);
  }
  if (!input.driveToken) return names.filter(Boolean);
  const listed = await Promise.all(folders(input.business).map((folder) => driveNames(input.driveToken as string, folder, fetchImpl)));
  return [...names, ...listed.flat()].filter(Boolean);
}

/** Read-only names from Notion invoices and the Draft, Recently, and Received folders. A missing token or any read error refuses the scan. Nothing is created or moved. */
export async function existingInvoiceNames(input: { business: InvoiceBusiness; driveToken?: string | null; fetchImpl?: typeof fetch }): Promise<string[]> {
  if (!input.driveToken) throw new Error(invoiceScanFailure);
  return invoiceNumberTexts(input);
}
