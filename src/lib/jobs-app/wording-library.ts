import type { Business } from "@/lib/jobs-app/types";

/**
 * Reads the invoice wording and clause libraries. The Notion tables are the
 * source today. A later platform can replace this module without changing the draft.
 */
export type WordingExample = {
  invoiceNo: string;
  brand: string;
  objective: string;
  tasks: string;
  notes: string;
  quality: string;
};

export type ClauseExample = {
  title: string;
  text: string;
  when: string;
};

export type WordingLibrary = {
  examples(brand: Business): Promise<WordingExample[]>;
  clauses(brand: Business): Promise<ClauseExample[]>;
};

const wordingSource = "42091037-f9ca-8145-b1e0-000b3df98661";
const clauseSource = "42091037-f9ca-81d0-9e78-000b2b6ad003";
const notionVersion = "2025-09-03";

function brandName(brand: Business): string {
  return brand === "emoro" ? "Emoro Building" : "Emporo Plumbing";
}

function clauseBrand(brand: Business): string {
  return brand === "emoro" ? "Emoro" : "Emporo";
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[] };
  const parts = row.title ?? row.rich_text ?? [];
  return parts.map((part) => part.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
}

function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: string } }).select?.name;
  return typeof name === "string" ? name : "";
}

export function notionWordingLibrary(fetchImpl: typeof fetch = fetch): WordingLibrary {
  return {
    async examples(brand) {
      return query(wordingSource, { property: "Brand", select: { equals: brandName(brand) } }, fetchImpl).then((rows) =>
        rows
          .map((row) => ({
            invoiceNo: plain(row["Invoice No"]),
            brand: selectName(row.Brand),
            objective: plain(row["Primary Objective"]),
            tasks: plain(row["Tasks Completed"]),
            notes: plain(row.Notes),
            quality: selectName(row.Quality),
          }))
          .filter((row) => row.objective || row.tasks)
          .sort((left, right) => Number(right.quality.startsWith("Gold")) - Number(left.quality.startsWith("Gold")))
          .slice(0, 8),
      );
    },
    async clauses(brand) {
      return query(clauseSource, { property: "Version", select: { equals: "v1 current" } }, fetchImpl).then((rows) =>
        rows
          .map((row) => ({
            title: plain(row.Clause),
            text: plain(row.Text),
            when: plain(row["When to use"]),
            applies: Array.isArray((row["Applies to"] as { multi_select?: { name?: string }[] } | undefined)?.multi_select)
              ? ((row["Applies to"] as { multi_select: { name?: string }[] }).multi_select.map((item) => item.name ?? "").filter(Boolean))
              : [],
          }))
          .filter((row) => row.text && (row.applies.length === 0 || row.applies.includes(clauseBrand(brand)) || row.applies.includes("General")))
          .slice(0, 24)
          .map(({ title, text, when }) => ({ title, text, when })),
      );
    },
  };
}

async function query(source: string, filter: Record<string, unknown>, fetchImpl: typeof fetch): Promise<Record<string, unknown>[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  try {
    const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ filter, page_size: 25 }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return [];
    const json = (await response.json()) as { results?: { properties?: Record<string, unknown> }[] };
    return (json.results ?? []).map((row) => row.properties ?? {});
  } catch {
    return [];
  }
}
