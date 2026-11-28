import type { Business } from "@/lib/jobs-app/types";
import { quotePlaceholderKeys, quoteReplaceRequests, type QuoteSections } from "@/lib/jobs-app/draft-copy";

const notionVersion = "2025-09-03";
const quoteSources: Record<Business, string> = {
  emoro: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee",
  emporo: "ee091037-f9ca-8218-b523-87b16fdf4085",
};

export function quoteHookEnv(business: Business, pricing: "one" | "two"): string {
  if (business === "emoro") return pricing === "one" ? "MAKE_QUOTE_EMORO_ONE_URL" : "MAKE_QUOTE_EMORO_TWO_URL";
  return pricing === "one" ? "MAKE_QUOTE_EMPORO_ONE_URL" : "MAKE_QUOTE_EMPORO_TWO_URL";
}

export function quoteHookUrl(business: Business, pricing: "one" | "two"): string | null {
  const value = process.env[quoteHookEnv(business, pricing)]?.trim() ?? "";
  return value.startsWith("https://") ? value : null;
}

/** Shape the existing One Price / Two Option button hooks already map (`1.data.properties`). Amounts stay empty. */
export function quoteHookBody(input: { quoteId: string; customer: string; address: string; issueDate: string }): Record<string, unknown> {
  const title = (text: string) => ({ title: [{ plain_text: text }] });
  return {
    data: {
      properties: {
        "Quote ID": title(input.quoteId),
        "Customer Name (rollup)": { rollup: { array: [{ title: [{ plain_text: input.customer }] }] } },
        "Property (rollup)": { rollup: { array: [{ title: [{ plain_text: input.address }] }] } },
        "Issue Date": { date: { start: input.issueDate } },
        "Due Date": { formula: { date: { start: input.issueDate } } },
        "Quoted Amount": { number: null },
        "Quoted Amount (inc GST)": { formula: { number: null } },
        "Standard Increase Allowance (Number)": { formula: { number: null } },
      },
    },
  };
}

export function quotePlaceholderValues(sections: QuoteSections): Record<(typeof quotePlaceholderKeys)[number], string> {
  return {
    service_overview: sections.serviceOverview,
    work_item_1_title: sections.workItems[0]?.title ?? "",
    work_item_1_desc: sections.workItems[0]?.desc ?? "",
    work_item_2_title: sections.workItems[1]?.title ?? "",
    work_item_2_desc: sections.workItems[1]?.desc ?? "",
    work_item_3_title: sections.workItems[2]?.title ?? "",
    work_item_3_desc: sections.workItems[2]?.desc ?? "",
    main_materials: sections.materials,
    job_specific_note_1: sections.notes[0] ?? "",
    job_specific_note_2: sections.notes[1] ?? "",
    job_specific_note_3: sections.notes[2] ?? "",
  };
}

function notionHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion };
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[] };
  return (row.rich_text ?? row.title ?? []).map((part) => part.plain_text ?? "").join("").trim();
}

export async function findExistingQuoteDoc(business: Business, jobPageId: string, fetchImpl: typeof fetch): Promise<string> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${quoteSources[business]}/query`, {
    method: "POST",
    headers: notionHeaders(token),
    body: JSON.stringify({
      filter: { and: [{ property: "Job", relation: { contains: jobPageId } }, { property: "Google Doc ID", rich_text: { is_not_empty: true } }] },
      page_size: 1,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { results?: { properties?: Record<string, unknown> }[] };
  return plain(json.results?.[0]?.properties?.["Google Doc ID"]);
}

export async function createQuotePage(
  input: { business: Business; jobPageId: string; title: string; pricing: "one" | "two"; issueDate: string },
  fetchImpl: typeof fetch,
): Promise<string> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) throw new Error("Quotes aren't set up yet.");
  const response = await fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: notionHeaders(token),
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: quoteSources[input.business] },
      properties: {
        "Quote ID": { title: [{ text: { content: input.title.slice(0, 120) } }] },
        "Issue Date": { date: { start: input.issueDate } },
        "Pricing Type": { select: { name: input.pricing === "one" ? "One price" : "Two options" } },
        Status: { select: { name: "Draft" } },
        Job: { relation: [{ id: input.jobPageId }] },
      },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote page could not be created.");
  const json = (await response.json()) as { id?: string };
  if (!json.id) throw new Error("The quote page could not be created.");
  return json.id;
}

export async function readQuoteDocId(pageId: string, fetchImpl: typeof fetch): Promise<string> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    headers: notionHeaders(token),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  return plain(json.properties?.["Google Doc ID"]);
}

export async function fillQuotePlaceholders(docId: string, sections: QuoteSections, fetchImpl: typeof fetch): Promise<void> {
  const token = await googleToken(fetchImpl);
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests: quoteReplaceRequests(quotePlaceholderValues(sections)) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote wording could not be written.");
}

async function googleToken(fetchImpl: typeof fetch): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote wording could not be written.");
  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) throw new Error("The quote wording could not be written.");
  return json.access_token;
}
