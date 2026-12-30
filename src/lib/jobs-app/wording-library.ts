import type { Business } from "@/lib/jobs-app/types";
import { loadNeonClauses, loadNeonWording } from "@/lib/platform/library/store";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";

/**
 * Reads the invoice wording and clause libraries. Neon is used first.
 * If those tables have no wording or clause rows yet, the Notion tables are read.
 */
export type WordingExample = {
  invoiceNo: string;
  brand: string;
  jobType: string;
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

export type LibraryContext = {
  text?: string;
  invoiceType?: string;
  /** Quote drafts skip invoice-only clauses. Invoice drafts skip quote-only clauses. */
  document?: "invoice" | "quote";
};

export type WordingLibrary = {
  examples(brand: Business, context?: LibraryContext): Promise<WordingExample[]>;
  clauses(brand: Business, context?: LibraryContext): Promise<ClauseExample[]>;
};

const wordingSource = "42091037-f9ca-8145-b1e0-000b3df98661";
const clauseSource = "42091037-f9ca-81d0-9e78-000b2b6ad003";
const notionVersion = "2025-09-03";

/** Enough style for the model. The rest of the library stays out of the prompt. */
export const wordingExampleLimit = 6;
export const clauseExampleLimit = 10;

const invoiceTypeNamesList = ["General", "Final", "Deposit", "Stage 1", "Stage 2"] as const;
const invoiceTypeNames = new Set<string>(invoiceTypeNamesList);
const skipWords = new Set(["and", "the", "for", "with", "from", "only", "etc", "job", "work"]);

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

function multi(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const items = (value as { multi_select?: { name?: string }[] }).multi_select;
  if (!Array.isArray(items)) return [];
  return items.map((item) => item.name ?? "").filter(Boolean);
}

function words(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !skipWords.has(word));
}

function overlap(context: string, sample: string): number {
  const haystack = new Set(words(context));
  if (haystack.size === 0) return 0;
  let score = 0;
  const seen = new Set<string>();
  for (const word of words(sample)) {
    if (seen.has(word) || !haystack.has(word)) continue;
    seen.add(word);
    score += 1;
  }
  return score;
}

type StoredClause = ClauseExample & { applies: string[]; code: string };

/** N-QTE rows are written for quotations. Invoice types in Applies to mark an invoice clause. */
export function clauseAudience(row: { code?: string; applies?: readonly string[] }): "quote" | "invoice" | "shared" {
  const code = (row.code ?? "").trim().toUpperCase();
  const quote = code.startsWith("N-QTE");
  const invoice = (row.applies ?? []).some((item) => invoiceTypeNames.has(item));
  if (quote && !invoice) return "quote";
  if (invoice && !quote) return "invoice";
  return "shared";
}

export function selectWordingExamples(rows: readonly WordingExample[], brand: Business, context: LibraryContext = {}): WordingExample[] {
  const company = brandName(brand);
  const text = context.text ?? "";
  return rows
    .filter((row) => row.brand === company && (row.objective || row.tasks))
    .map((row, index) => {
      const typeHit = words(row.jobType).some((word) => text.toLowerCase().includes(word));
      const quality = row.quality.startsWith("Gold") ? 3 : row.quality.startsWith("Good") ? 1 : 0;
      const score = (typeHit ? 8 : 0) + quality + overlap(text, `${row.jobType} ${row.objective} ${row.tasks}`);
      return { row, index, score };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, wordingExampleLimit)
    .map((item) => item.row);
}

export function selectClauses(rows: readonly StoredClause[], brand: Business, context: LibraryContext = {}): ClauseExample[] {
  const company = clauseBrand(brand);
  const invoiceType = context.invoiceType ?? "";
  const text = context.text ?? "";
  return rows
    .filter((row) => {
      if (!row.text) return false;
      const document = context.document ?? (invoiceType ? "invoice" : "");
      const audience = clauseAudience(row);
      if (document === "invoice" && audience === "quote") return false;
      if (document === "quote" && audience === "invoice") return false;
      const brands = row.applies.filter((item) => item === "Emoro" || item === "Emporo");
      if (brands.length > 0 && !row.applies.includes(company) && !row.applies.includes("General")) return false;
      const types = row.applies.filter((item) => invoiceTypeNames.has(item));
      if (invoiceType && types.length > 0 && !types.includes(invoiceType) && !types.includes("General")) return false;
      return true;
    })
    .map((row, index) => ({ row, index, score: overlap(text, `${row.title} ${row.when} ${row.text}`) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, clauseExampleLimit)
    .map(({ row }) => ({ title: row.title, text: row.text, when: row.when }));
}

function wordingFrom(row: Record<string, unknown>): WordingExample {
  return {
    invoiceNo: plain(row["Invoice No"]),
    brand: selectName(row.Brand),
    jobType: selectName(row["Job Type"]),
    objective: plain(row["Primary Objective"]),
    tasks: plain(row["Tasks Completed"]),
    notes: plain(row.Notes),
    quality: selectName(row.Quality),
  };
}

function clauseFrom(row: Record<string, unknown>): StoredClause {
  return {
    title: plain(row.Clause),
    text: plain(row.Text),
    when: plain(row["When to use"]),
    applies: multi(row["Applies to"]),
    code: plain(row.Code),
  };
}

export function notionWordingLibrary(fetchImpl: typeof fetch = fetch): WordingLibrary {
  const cache = new Map<string, Promise<Record<string, unknown>[]>>();
  function load(source: string): Promise<Record<string, unknown>[]> {
    const cached = cache.get(source);
    if (cached) return cached;
    const pending = queryAll(source, fetchImpl);
    cache.set(source, pending);
    return pending;
  }
  return {
    async examples(brand, context) {
      return selectWordingExamples((await load(wordingSource)).map(wordingFrom), brand, context);
    },
    async clauses(brand, context) {
      const rows = (await load(clauseSource)).filter((row) => selectName(row.Version) === "v1 current").map(clauseFrom);
      return selectClauses(rows, brand, context);
    },
  };
}

/** Neon wording and clauses first. Empty Neon tables fall back to Notion. */
export function platformWordingLibrary(fetchImpl: typeof fetch = fetch): WordingLibrary {
  const onlyNeon = neonOnlyOn();
  const notion = notionWordingLibrary(fetchImpl);
  return {
    async examples(brand, context) {
      if (onlyNeon) {
        const rows = await loadNeonWording(brand);
        if (!rows.length) throw Error("Neon wording library is unavailable.");
        return selectWordingExamples(rows, brand, context);
      }
      const rows = await loadNeonWording(brand).catch(() => []);
      if (rows.length > 0) return selectWordingExamples(rows, brand, context);
      return notion.examples(brand, context);
    },
    async clauses(brand, context) {
      if (onlyNeon) {
        const rows = await loadNeonClauses();
        if (!rows.length) throw Error("Neon clause library is unavailable.");
        return selectClauses(rows, brand, context);
      }
      const rows = await loadNeonClauses().catch(() => []);
      if (rows.length > 0) return selectClauses(rows, brand, context);
      return notion.clauses(brand, context);
    },
  };
}

async function queryAll(source: string, fetchImpl: typeof fetch): Promise<Record<string, unknown>[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  const rows: Record<string, unknown>[] = [];
  let cursor = "";
  try {
    for (let page = 0; page < 20; page += 1) {
      const body: Record<string, unknown> = { page_size: 100 }; // Notion may still return 25; has_more continues.
      if (cursor) body.start_cursor = cursor;
      const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return rows;
      const json = (await response.json()) as { results?: { properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
      for (const result of json.results ?? []) rows.push(result.properties ?? {});
      if (json.has_more !== true || !json.next_cursor) break;
      cursor = json.next_cursor;
    }
  } catch {
    return rows;
  }
  return rows;
}
