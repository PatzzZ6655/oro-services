/**
 * Idempotent import of the Notion clause and wording libraries, plus the
 * ORO Price Index work-type stats, onto the platform test branch.
 *
 *   PLATFORM_DATABASE_URL=postgres://... NOTION_TOKEN=... \
 *     node --experimental-strip-types --import ./test/register.mjs scripts/import-notion-library.mts
 *
 * Optional Google Sheets refresh:
 *   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... GOOGLE_DRIVE_REFRESH_TOKEN=...
 *
 * Does not change Notion, templates, or production.
 */
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { clauseBusinessFromApplies, libraryBusinessFromBrand } from "@/lib/jobs-app/notes-library";
import { priceIndexSnapshot, type PriceIndexRow } from "@/lib/jobs-app/price-index";
import { assertCopyTarget } from "@/lib/platform/guard";
import { ensureLibrarySchema, upsertImportedSnippet, upsertPriceIndex } from "@/lib/platform/library/store";

const wordingSource = "42091037-f9ca-8145-b1e0-000b3df98661";
const clauseSource = "42091037-f9ca-81d0-9e78-000b2b6ad003";
const priceSheetId = "12aQReY6qqR95DKAT8SZV9rIjNx1Z2z1-jhsbZUKRzXA";
const notionVersion = "2025-09-03";

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "The import failed.";
  if (/postgres:\/\/|password|secret|PLATFORM_DATABASE_URL|NOTION_TOKEN|refresh_token/i.test(message)) {
    return "The import could not reach Notion, Sheets, or the test database.";
  }
  return message;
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

async function queryNotion(source: string, token: string): Promise<{ id: string; properties: Record<string, unknown> }[]> {
  const rows: { id: string; properties: Record<string, unknown> }[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const body: Record<string, unknown> = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const response = await fetch(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error("Notion library query failed.");
    const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
    for (const result of json.results ?? []) {
      if (result.id) rows.push({ id: result.id, properties: result.properties ?? {} });
    }
    if (json.has_more !== true || !json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return rows;
}

async function googleToken(): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  if (![...body.values()].every(Boolean)) return "";
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { access_token?: string };
  return json.access_token ?? "";
}

function amount(value: string): number | null {
  const cleaned = value.replace(/[$,]/g, "").trim();
  if (!cleaned) return null;
  const next = Number(cleaned);
  return Number.isFinite(next) ? next : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0);
}

async function loadPriceRows(): Promise<PriceIndexRow[]> {
  const token = await googleToken();
  if (!token) return [...priceIndexSnapshot];
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${priceSheetId}/values/${encodeURIComponent("Index!A1:T400")}?valueRenderOption=UNFORMATTED_VALUE`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return [...priceIndexSnapshot];
  const json = (await response.json()) as { values?: (string | number)[][] };
  const table = json.values ?? [];
  const header = (table[0] ?? []).map((cell) => String(cell));
  const workAt = header.indexOf("Work type");
  const exAt = header.indexOf("Ex GST");
  const highAt = header.indexOf("Ex GST (range high)");
  const incAt = header.indexOf("Incl GST");
  const statsAt = header.indexOf("In stats?");
  if (workAt < 0 || exAt < 0 || statsAt < 0) return [...priceIndexSnapshot];
  const groups = new Map<string, { ex: number[]; inc: number[] }>();
  for (const raw of table.slice(1)) {
    if (String(raw[statsAt] ?? "").trim() !== "Y") continue;
    const work = String(raw[workAt] ?? "").trim();
    const ex = amount(String(raw[exAt] ?? ""));
    if (!work || ex === null) continue;
    const high = highAt >= 0 ? amount(String(raw[highAt] ?? "")) : null;
    const exValue = high === null ? ex : (ex + high) / 2;
    const inc = high === null && incAt >= 0 ? amount(String(raw[incAt] ?? "")) : null;
    const group = groups.get(work) ?? { ex: [], inc: [] };
    group.ex.push(exValue);
    group.inc.push(inc ?? exValue * 1.1);
    groups.set(work, group);
  }
  if (groups.size === 0) return [...priceIndexSnapshot];
  const keywords = new Map(priceIndexSnapshot.map((row) => [row.workType, row.keywords]));
  return [...groups.entries()].map(([workType, group]) => {
    const avgEx = group.ex.reduce((sum, value) => sum + value, 0) / group.ex.length;
    const avgInc = group.inc.reduce((sum, value) => sum + value, 0) / group.inc.length;
    return {
      workType,
      business: "both" as const,
      keywords: keywords.get(workType) ?? workType.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3),
      sampleCount: group.ex.length,
      avgExGst: Math.round(avgEx * 100) / 100,
      avgIncGst: Math.round(avgInc * 100) / 100,
      minAmount: Math.min(...group.ex),
      maxAmount: Math.max(...group.ex),
      medianAmount: Math.round(median(group.ex) * 100) / 100,
    };
  });
}

const target = process.env.PLATFORM_DATABASE_URL ?? "";
try {
  assertCopyTarget(target, process.env.DATABASE_URL ?? "");
} catch (error) {
  console.error(safeMessage(error));
  process.exit(1);
}
const token = process.env.NOTION_TOKEN?.trim() ?? "";
if (!token) {
  console.error("NOTION_TOKEN is not set.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseConnectionString(target), max: 1 });
const query: Query = async (text, params = []) => (await pool.query(text, params)).rows as never[];

try {
  await ensureLibrarySchema(query);
  const [clauses, wording, prices] = await Promise.all([
    queryNotion(clauseSource, token),
    queryNotion(wordingSource, token),
    loadPriceRows(),
  ]);
  for (const page of clauses) {
    const applies = multi(page.properties["Applies to"]);
    const version = selectName(page.properties.Version);
    await upsertImportedSnippet(query, {
      kind: "clause",
      business: clauseBusinessFromApplies(applies),
      category: selectName(page.properties.Category),
      tags: applies,
      title: plain(page.properties.Clause),
      body: plain(page.properties.Text),
      sourceNotionId: page.id,
      active: version === "v1 current" || version === "",
      meta: {
        when: plain(page.properties["When to use"]),
        applies,
        code: plain(page.properties.Code),
        version,
      },
    });
  }
  for (const page of wording) {
    const brand = selectName(page.properties.Brand);
    const objective = plain(page.properties["Primary Objective"]);
    const tasks = plain(page.properties["Tasks Completed"]);
    const notes = plain(page.properties.Notes);
    await upsertImportedSnippet(query, {
      kind: "wording",
      business: libraryBusinessFromBrand(brand),
      category: selectName(page.properties["Job Type"]),
      tags: [selectName(page.properties.Type), selectName(page.properties.Quality)].filter(Boolean),
      title: plain(page.properties["Invoice No"]) || "Wording example",
      body: [objective, tasks, notes].filter(Boolean).join("\n"),
      sourceNotionId: page.id,
      active: selectName(page.properties.Source) !== "TEST",
      meta: {
        invoiceNo: plain(page.properties["Invoice No"]),
        brand,
        jobType: selectName(page.properties["Job Type"]),
        objective,
        tasks,
        notes,
        quality: selectName(page.properties.Quality),
      },
    });
  }
  for (const row of prices) await upsertPriceIndex(query, row);
  console.log(`Imported ${clauses.length} clauses, ${wording.length} wording rows, ${prices.length} price rows.`);
} catch (error) {
  console.error(safeMessage(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
