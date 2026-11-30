import "server-only";
import { unstable_cache } from "next/cache";
import { googleDocPlainText } from "@/lib/jobs-app/quote-doc";
import { mapInvoice } from "@/lib/platform/map";
import { isLivePage, type NotionPage } from "@/lib/platform/fields";
import { readOnlyNotionFetch, type FetchLike } from "@/lib/platform/notion";
import { platformSources } from "@/lib/platform/catalog";
import { compareRecentInvoices, compareUnread, compareView, duePolicy, invoiceKindFrom, type CompareView } from "@/lib/platform/invoices/recent";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";

const notionVersion = "2025-09-03";
const docLabel: Record<InvoiceKind, string> = {
  general: "general_doc",
  deposit: "deposit_doc",
  stage1: "stage_1_doc",
  stage2: "stage_2_doc",
  final: "final_doc",
};

const unread = compareUnread;

async function latestInvoicePages(sourceId: string, token: string, fetchImpl: FetchLike): Promise<NotionPage[]> {
  const call = readOnlyNotionFetch(fetchImpl);
  const load = async (sorts: unknown) => call(`https://api.notion.com/v1/data_sources/${sourceId}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ page_size: 20, ...(sorts ? { sorts } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  let response = await load([{ property: "Issue Date", direction: "descending" }]);
  if (!response.ok) response = await load([{ timestamp: "last_edited_time", direction: "descending" }]);
  if (!response.ok) return [];
  const body = (await response.json()) as { results?: unknown[] };
  return (body.results ?? []).filter((item): item is NotionPage => Boolean(item) && typeof item === "object" && isLivePage(item as NotionPage));
}

async function googleAccessToken(fetchImpl: FetchLike): Promise<string> {
  const client = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const refresh = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "";
  if (!client || !secret || refresh.length < 20) return "";
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { access_token?: unknown };
  return typeof json.access_token === "string" ? json.access_token : "";
}

async function readDoc(docId: string, token: string, fetchImpl: FetchLike): Promise<{ title: string; text: string } | null> {
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { title?: unknown };
  return { title: typeof json.title === "string" ? json.title : "", text: googleDocPlainText(json) };
}

/** Read-only. Queries Notion and reads Google Doc text. It does not copy, send, or edit anything. */
export async function recentInvoiceNote(fetchImpl: FetchLike = fetch): Promise<CompareView> {
  const notion = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!notion) return unread;
  try {
    return await Promise.race([
      readLatest(notion, fetchImpl),
      new Promise<CompareView>((resolve) => setTimeout(() => resolve(unread), 45_000)),
    ]);
  } catch {
    return unread;
  }
}

async function pooled<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function readLatest(notion: string, fetchImpl: FetchLike): Promise<CompareView> {
  try {
    const google = await googleAccessToken(fetchImpl);
    if (!google) return unread;
    const [emoro, emporo] = await Promise.all([
      latestInvoicePages(platformSources.emoro.invoices, notion, fetchImpl),
      latestInvoicePages(platformSources.emporo.invoices, notion, fetchImpl),
    ]);
    const mapped = [
      ...emoro.map((page) => mapInvoice("emoro", page)),
      ...emporo.map((page) => mapInvoice("emporo", page)),
    ].sort((left, right) => right.issueDate.localeCompare(left.issueDate)).slice(0, 20);
    if (mapped.length === 0) return unread;
    const rows = await pooled(mapped, 4, async (invoice) => {
      const parsed = invoiceKindFrom(invoice.invoiceType, invoice.invoiceNumber);
      const doc = invoice.documents.find((item) => item.label === docLabel[parsed.kind] && item.externalId) ?? invoice.documents.find((item) => item.label.endsWith("_doc") && item.externalId);
      const source = { business: invoice.business, kind: parsed.kind, customerName: "", address: "", invoiceId: parsed.base, issueDate: invoice.issueDate, amountExGst: invoice.amountExGst };
      const due = duePolicy(invoice.issueDate);
      if (!doc?.externalId) {
        return { source, doc: { id: invoice.invoiceNumber, docId: "", docName: invoice.invoiceNumber, docText: "" }, due };
      }
      const text = await readDoc(doc.externalId, google, fetchImpl);
      if (!text) return null;
      return { source, doc: { id: invoice.invoiceNumber, docId: doc.externalId, docName: text.title, docText: text.text }, due };
    });
    const readable = rows.filter((row) => row !== null);
    if (readable.length === 0) return unread;
    return compareView(compareRecentInvoices(readable));
  } catch {
    return unread;
  }
}

async function loadRecentCompare(): Promise<CompareView> {
  return recentInvoiceNote();
}

/** Same 60 second cache as the jobs board. The read stays on Notion and Google Docs. */
export const loadCachedInvoiceCompare = unstable_cache(loadRecentCompare, ["platform-invoice-compare"], { revalidate: 60 });
