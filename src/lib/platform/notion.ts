import { isLivePage, notionId, type NotionPage } from "@/lib/platform/fields";

const notionVersion = "2025-09-03";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Query is a POST in Notion's API. Anything else is refused. */
export function readOnlyNotionFetch(inner: FetchLike): FetchLike {
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const allowed = method === "POST" && /\/v1\/data_sources\/[0-9a-f-]+\/query(?:\?|$)/.test(input);
    if (!allowed) throw new Error("Notion writes are not allowed.");
    return inner(input, init);
  };
}

export type SourcePages = { pages: NotionPage[]; unreadable: boolean };

function sourceMissing(status: number, body: unknown): boolean {
  if (status !== 404 || !body || typeof body !== "object") return false;
  const code = (body as { code?: unknown }).code;
  const message = (body as { message?: unknown }).message;
  const text = typeof message === "string" ? message : "";
  return code === "object_not_found" || /not shared with (?:your )?integration/i.test(text);
}

export async function queryDataSource(sourceId: string, sourceName: string, token: string, fetchImpl: FetchLike): Promise<SourcePages> {
  const pages: NotionPage[] = [];
  let cursor = "";
  const call = readOnlyNotionFetch(fetchImpl);
  do {
    const response = await call(`https://api.notion.com/v1/data_sources/${sourceId}/query`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (sourceMissing(response.status, body)) {
        console.error(`SOURCE_404 ${sourceName}`);
        return { pages: [], unreadable: true };
      }
      throw new Error(`Notion query failed (${response.status}).`);
    }
    const body = (await response.json()) as { results?: unknown[]; has_more?: unknown; next_cursor?: unknown };
    for (const item of body.results ?? []) {
      if (!item || typeof item !== "object") continue;
      const page = item as NotionPage;
      if (isLivePage(page)) pages.push(page);
    }
    cursor = body.has_more === true && typeof body.next_cursor === "string" ? body.next_cursor : "";
  } while (cursor);
  return { pages, unreadable: false };
}

export function pageId(page: NotionPage): string {
  return notionId(page.id);
}
