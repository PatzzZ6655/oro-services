import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {
  bathroomSeedSnippets,
  isLibraryBusiness,
  isLibraryKind,
  seedSnippetRows,
  type LibrarySnippet,
} from "@/lib/jobs-app/notes-library";
import { priceIndexSnapshot, type PriceIndexRow } from "@/lib/jobs-app/price-index";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import type { Business } from "@/lib/jobs-app/types";

type LibraryRow = {
  id: string;
  kind: string;
  business: string;
  category: string;
  tags: string[] | null;
  title: string;
  body: string;
  source_notion_id: string | null;
  active: boolean;
  meta: Record<string, unknown> | string | null;
};

type PriceRow = {
  work_type: string;
  business: string;
  keywords: string[] | null;
  sample_count: number | string;
  avg_ex_gst: number | string | null;
  avg_inc_gst: number | string | null;
  min_amount: number | string | null;
  max_amount: number | string | null;
  median_amount: number | string | null;
};

function asNumber(value: number | string | null | undefined): number {
  const next = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(next) ? next : 0;
}

function asMeta(value: LibraryRow["meta"]): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return value;
}

function asSnippet(row: LibraryRow): LibrarySnippet | null {
  if (!isLibraryKind(row.kind) || !isLibraryBusiness(row.business)) return null;
  return {
    id: row.id,
    kind: row.kind,
    business: row.business,
    category: row.category ?? "",
    tags: Array.isArray(row.tags) ? row.tags : [],
    title: row.title ?? "",
    body: row.body ?? "",
    sourceNotionId: row.source_notion_id ?? "",
    active: row.active !== false,
    meta: asMeta(row.meta),
  };
}

function asPrice(row: PriceRow): PriceIndexRow | null {
  if (!row.work_type || !isLibraryBusiness(row.business)) return null;
  return {
    workType: row.work_type,
    business: row.business,
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    sampleCount: asNumber(row.sample_count),
    avgExGst: asNumber(row.avg_ex_gst),
    avgIncGst: asNumber(row.avg_inc_gst),
    minAmount: asNumber(row.min_amount),
    maxAmount: asNumber(row.max_amount),
    medianAmount: asNumber(row.median_amount),
  };
}

export async function ensureLibrarySchema(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"library"))return;
  const files = [
    "db/migrations/044_notes_library_and_price_index.sql",
    "db/migrations/045_price_reference_stats.sql",
  ];
  for (const file of files) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    for (const statement of sqlStatements(source)) {
      if (!statement.trim()) continue;
      if (/\bplatform\.price_index\b/.test(statement)) continue;
      await query(statement);
    }
  }
}

export async function openLibraryQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  await ensureLibrarySchema(opened.query);
  return opened.query;
}

export async function listLibrarySnippets(query?: Query | null): Promise<LibrarySnippet[]> {
  const db = query === undefined ? await openLibraryQuery() : query;
  if (!db) return seedSnippetRows();
  const rows = await db<LibraryRow>(
    `SELECT id::text AS id, kind, business, category, tags, title, body, source_notion_id, active, meta
     FROM platform.notes_library
     ORDER BY kind, category, title`,
  ).catch(() => []);
  const snippets = rows.map(asSnippet).filter((row): row is LibrarySnippet => row !== null);
  return snippets.length > 0 ? snippets : seedSnippetRows();
}

export async function listPriceIndex(query?: Query | null): Promise<PriceIndexRow[]> {
  const db = query === undefined ? await openLibraryQuery() : query;
  if (!db) return [...priceIndexSnapshot];
  const rows = await db<PriceRow>(
    `SELECT work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount
     FROM platform.price_reference_stats
     ORDER BY work_type`,
  ).catch(() => []);
  const prices = rows.map(asPrice).filter((row): row is PriceIndexRow => row !== null);
  return prices.length > 0 ? prices : [...priceIndexSnapshot];
}

export async function saveLibrarySnippet(input: {
  id?: string;
  kind: string;
  business: string;
  category: string;
  tags: string[];
  title: string;
  body: string;
  active?: boolean;
}, query?: Query | null): Promise<LibrarySnippet | null> {
  if (!isLibraryKind(input.kind) || !isLibraryBusiness(input.business)) return null;
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) return null;
  const db = query === undefined ? await openLibraryQuery() : query;
  if (!db) return null;
  const tags = input.tags.map((tag) => tag.trim()).filter(Boolean);
  if (input.id) {
    const rows = await db<LibraryRow>(
      `UPDATE platform.notes_library
       SET kind = $2, business = $3, category = $4, tags = $5, title = $6, body = $7, active = $8, updated_at = now()
       WHERE id = $1::uuid
       RETURNING id::text AS id, kind, business, category, tags, title, body, source_notion_id, active, meta`,
      [input.id, input.kind, input.business, input.category.trim(), tags, title, body, input.active !== false],
    );
    return rows[0] ? asSnippet(rows[0]) : null;
  }
  const rows = await db<LibraryRow>(
    `INSERT INTO platform.notes_library (kind, business, category, tags, title, body, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id::text AS id, kind, business, category, tags, title, body, source_notion_id, active, meta`,
    [input.kind, input.business, input.category.trim(), tags, title, body, input.active !== false],
  );
  return rows[0] ? asSnippet(rows[0]) : null;
}

export async function archiveLibrarySnippet(id: string, query?: Query | null): Promise<boolean> {
  const db = query === undefined ? await openLibraryQuery() : query;
  if (!db || !id.trim()) return false;
  const rows = await db<{ id: string }>(
    `UPDATE platform.notes_library SET active = false, updated_at = now() WHERE id = $1::uuid RETURNING id::text AS id`,
    [id],
  );
  return rows.length > 0;
}

export async function loadNeonWording(business: Business, query?: Query | null) {
  const rows = await listLibrarySnippets(query);
  return rows
    .filter((row) => row.active && row.kind === "wording" && (row.business === "both" || row.business === business))
    .map((row) => ({
      invoiceNo: String(row.meta.invoiceNo ?? row.title),
      brand: String(row.meta.brand ?? (business === "emoro" ? "Emoro Building" : "Emporo Plumbing")),
      jobType: String(row.meta.jobType ?? row.category),
      objective: String(row.meta.objective ?? ""),
      tasks: String(row.meta.tasks ?? row.body),
      notes: String(row.meta.notes ?? ""),
      quality: String(row.meta.quality ?? ""),
    }));
}

export async function loadNeonClauses(query?: Query | null) {
  const rows = await listLibrarySnippets(query);
  return rows
    .filter((row) => row.active && row.kind === "clause" && row.body)
    .map((row) => ({
      title: row.title,
      text: row.body,
      when: String(row.meta.when ?? ""),
      applies: Array.isArray(row.meta.applies) ? row.meta.applies.filter((item): item is string => typeof item === "string") : row.tags,
      code: String(row.meta.code ?? ""),
    }));
}

export async function upsertImportedSnippet(query: Query, row: {
  kind: LibrarySnippet["kind"];
  business: LibrarySnippet["business"];
  category: string;
  tags: string[];
  title: string;
  body: string;
  sourceNotionId: string;
  active: boolean;
  meta: Record<string, unknown>;
}): Promise<void> {
  await query(
    `INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active, meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (source_notion_id) WHERE source_notion_id IS NOT NULL AND source_notion_id <> ''
     DO UPDATE SET
       kind = EXCLUDED.kind,
       business = EXCLUDED.business,
       category = EXCLUDED.category,
       tags = EXCLUDED.tags,
       title = EXCLUDED.title,
       body = EXCLUDED.body,
       active = EXCLUDED.active,
       meta = EXCLUDED.meta,
       updated_at = now()`,
    [row.kind, row.business, row.category, row.tags, row.title, row.body, row.sourceNotionId, row.active, JSON.stringify(row.meta)],
  );
}

export async function upsertPriceIndex(query: Query, row: PriceIndexRow): Promise<void> {
  await query(
    `INSERT INTO platform.price_reference_stats (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (work_type, business) DO UPDATE SET
       keywords = EXCLUDED.keywords,
       sample_count = EXCLUDED.sample_count,
       avg_ex_gst = EXCLUDED.avg_ex_gst,
       avg_inc_gst = EXCLUDED.avg_inc_gst,
       min_amount = EXCLUDED.min_amount,
       max_amount = EXCLUDED.max_amount,
       median_amount = EXCLUDED.median_amount,
       updated_at = now()`,
    [row.workType, row.business, row.keywords, row.sampleCount, row.avgExGst, row.avgIncGst, row.minAmount, row.maxAmount, row.medianAmount],
  );
}

export { bathroomSeedSnippets };
