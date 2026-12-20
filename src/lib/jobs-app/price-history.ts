import type { Query } from "@/lib/jobs/queries";
import { matchPriceIndex, priceIndexSnapshot, type PriceHint } from "@/lib/jobs-app/price-index";
import type { Business } from "@/lib/jobs-app/types";
import { openLibraryQuery } from "@/lib/platform/library/store";

export const priceHistoryBusinesses = ["emoro", "emporo", "other"] as const;
export const priceHistorySourceKinds = ["invoice", "quote", "email_quote", "other_company"] as const;

export type PriceHistoryBusiness = (typeof priceHistoryBusinesses)[number];
export type PriceHistorySourceKind = (typeof priceHistorySourceKinds)[number];

export type PriceHistoryEntry = {
  entryKey: string;
  business: PriceHistoryBusiness;
  sourceKind: PriceHistorySourceKind;
  docNumber: string;
  docDate: string;
  address: string;
  trade: string;
  workType: string;
  summary: string;
  amountExGst: number | null;
  amountIncGst: number | null;
  inStats: boolean;
  needsCheck: boolean;
  docUrl: string;
  pdfUrl: string;
  searchText: string;
};

export type PriceHistoryLatest = {
  docNumber: string;
  docDate: string;
  amountIncGst: number | null;
  address: string;
  docUrl: string;
  pdfUrl: string;
  sourceKind: PriceHistorySourceKind | "";
  business: PriceHistoryBusiness | "";
};

export type PriceHistoryHint = {
  trade: string;
  workType: string;
  count: number;
  minIncGst: number;
  maxIncGst: number;
  medianIncGst: number;
  latest: PriceHistoryLatest | null;
  samples: PriceHistoryLatest[];
  text: string;
  source: "history" | "snapshot";
};

export type PriceHistoryStats = {
  count: number;
  minIncGst: number | null;
  maxIncGst: number | null;
  medianIncGst: number | null;
  latestDate: string;
  latestIncGst: number | null;
};

export type PriceHistorySearch = {
  q?: string;
  trade?: string;
  workType?: string;
  business?: PriceHistoryBusiness | "all" | "";
  sourceKind?: PriceHistorySourceKind | "all" | "";
};

export type PriceHistorySearchResult = {
  rows: PriceHistoryEntry[];
  stats: PriceHistoryStats;
  trades: string[];
  workTypes: string[];
  source: "history" | "snapshot";
};

type HistoryRow = {
  entry_key: string;
  business: string;
  source_kind: string;
  doc_number: string;
  doc_date: string | Date | null;
  address: string;
  trade: string;
  work_type: string;
  summary: string;
  amount_ex_gst: number | string | null;
  amount_inc_gst: number | string | null;
  in_stats: boolean | string | null;
  needs_check: boolean | string | null;
  doc_url: string;
  pdf_url: string;
  search_text: string;
};

let testQuery: Query | null | undefined;

/** Test hook. Pass null to force the snapshot fallback. */
export function usePriceHistoryQueryForTests(query: Query | null | undefined): void {
  testQuery = query;
}

export function isPriceHistoryBusiness(value: unknown): value is PriceHistoryBusiness {
  return priceHistoryBusinesses.includes(value as PriceHistoryBusiness);
}

export function isPriceHistorySourceKind(value: unknown): value is PriceHistorySourceKind {
  return priceHistorySourceKinds.includes(value as PriceHistorySourceKind);
}

function asNumber(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const next = typeof value === "number" ? value : Number(value);
  return Number.isFinite(next) ? next : null;
}

function asBool(value: boolean | string | null | undefined, fallback: boolean): boolean {
  if (value === true || value === "t" || value === "true") return true;
  if (value === false || value === "f" || value === "false") return false;
  return fallback;
}

function asDate(value: string | Date | null | undefined): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value.trim()) return value.trim().slice(0, 10);
  return "";
}

function money(value: number): string {
  return value.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function tokens(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
}

function asEntry(row: HistoryRow): PriceHistoryEntry | null {
  if (!row.entry_key || !isPriceHistoryBusiness(row.business) || !isPriceHistorySourceKind(row.source_kind)) return null;
  return {
    entryKey: row.entry_key,
    business: row.business,
    sourceKind: row.source_kind,
    docNumber: row.doc_number ?? "",
    docDate: asDate(row.doc_date),
    address: row.address ?? "",
    trade: row.trade ?? "",
    workType: row.work_type ?? "",
    summary: row.summary ?? "",
    amountExGst: asNumber(row.amount_ex_gst),
    amountIncGst: asNumber(row.amount_inc_gst),
    inStats: asBool(row.in_stats, true),
    needsCheck: asBool(row.needs_check, false),
    docUrl: row.doc_url ?? "",
    pdfUrl: row.pdf_url ?? "",
    searchText: row.search_text ?? "",
  };
}

function latestOf(row: PriceHistoryEntry): PriceHistoryLatest {
  return {
    docNumber: row.docNumber,
    docDate: row.docDate,
    amountIncGst: row.amountIncGst,
    address: row.address,
    docUrl: row.docUrl,
    pdfUrl: row.pdfUrl,
    sourceKind: row.sourceKind,
    business: row.business,
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const left = sorted[mid - 1];
  const right = sorted[mid];
  if (left == null || right == null) return null;
  return Number(((left + right) / 2).toFixed(2));
}

function statsRows(rows: PriceHistoryEntry[]): PriceHistoryEntry[] {
  return rows.filter((row) => row.inStats && row.amountIncGst != null);
}

export function priceHistoryStats(rows: PriceHistoryEntry[]): PriceHistoryStats {
  const counted = statsRows(rows);
  const amounts = counted.map((row) => row.amountIncGst).filter((value): value is number => value != null);
  const latest = [...counted].sort((a, b) => b.docDate.localeCompare(a.docDate) || b.docNumber.localeCompare(a.docNumber))[0];
  return {
    count: counted.length,
    minIncGst: amounts.length ? Math.min(...amounts) : null,
    maxIncGst: amounts.length ? Math.max(...amounts) : null,
    medianIncGst: median(amounts),
    latestDate: latest?.docDate ?? "",
    latestIncGst: latest?.amountIncGst ?? null,
  };
}

export function priceHistoryHintText(hint: Omit<PriceHistoryHint, "text" | "samples" | "source">): string {
  const samples = hint.count === 1 ? "1 past job" : `${hint.count} past jobs`;
  const latest = hint.latest?.amountIncGst != null
    ? ` Latest $${money(hint.latest.amountIncGst)} inc GST${hint.latest.docDate ? ` on ${hint.latest.docDate}` : ""}${hint.latest.docNumber ? ` · ${hint.latest.docNumber}` : ""}.`
    : "";
  return `Price reference for ${hint.workType}: $${money(hint.minIncGst)} to $${money(hint.maxIncGst)} inc GST, median $${money(hint.medianIncGst)}, ${samples}.${latest} This does not change the amount you type.`;
}

function snapshotHint(hint: PriceHint): PriceHistoryHint {
  return {
    trade: "",
    workType: hint.workType,
    count: hint.sampleCount,
    minIncGst: hint.minAmount,
    maxIncGst: hint.maxAmount,
    medianIncGst: hint.medianAmount,
    latest: null,
    samples: [],
    text: hint.text,
    source: "snapshot",
  };
}

function scoreText(text: string, row: PriceHistoryEntry): number {
  const haystack = text.toLowerCase();
  const words = new Set(tokens(text));
  let score = 0;
  if (row.workType && haystack.includes(row.workType.toLowerCase())) score += 8;
  if (row.trade && haystack.includes(row.trade.toLowerCase())) score += 3;
  for (const word of tokens(`${row.workType} ${row.trade}`)) {
    if (words.has(word)) score += 1;
  }
  const blob = `${row.summary} ${row.searchText}`.toLowerCase();
  for (const word of words) {
    if (blob.includes(word)) score += 1;
  }
  return score;
}

function preferredWorkType(text: string, business: Business | "", rows: PriceHistoryEntry[]): string {
  const snapshot = matchPriceIndex(text, priceIndexSnapshot, business);
  if (snapshot?.workType && rows.some((row) => row.workType === snapshot.workType)) return snapshot.workType;
  const scores = new Map<string, number>();
  for (const row of rows) {
    if (!row.workType) continue;
    scores.set(row.workType, Math.max(scores.get(row.workType) ?? 0, scoreText(text, row)));
  }
  let best = "";
  let bestScore = 0;
  for (const [workType, score] of scores) {
    if (score > bestScore) {
      best = workType;
      bestScore = score;
    }
  }
  return bestScore >= 2 ? best : snapshot?.workType ?? "";
}

export function matchPriceHistory(text: string, rows: PriceHistoryEntry[], business: Business | "" = ""): PriceHistoryHint | null {
  if (!text.trim() || rows.length === 0) return null;
  const workType = preferredWorkType(text, business, rows);
  if (!workType) return null;
  const sameType = rows.filter((row) => row.workType === workType);
  const sameBusiness = business ? sameType.filter((row) => row.business === business) : sameType;
  const pool = statsRows(sameBusiness).length > 0 ? sameBusiness : sameType;
  const counted = statsRows(pool);
  if (counted.length === 0) return null;
  const stats = priceHistoryStats(pool);
  if (stats.minIncGst == null || stats.maxIncGst == null || stats.medianIncGst == null) return null;
  const ordered = [...counted].sort((a, b) => b.docDate.localeCompare(a.docDate) || b.docNumber.localeCompare(a.docNumber));
  const latestRow = ordered[0] ?? null;
  const hint = {
    trade: latestRow?.trade || pool[0]?.trade || "",
    workType,
    count: stats.count,
    minIncGst: stats.minIncGst,
    maxIncGst: stats.maxIncGst,
    medianIncGst: stats.medianIncGst,
    latest: latestRow ? latestOf(latestRow) : null,
    samples: ordered.slice(0, 3).map(latestOf),
  };
  return { ...hint, text: priceHistoryHintText(hint), source: "history" };
}

export function filterPriceHistory(rows: PriceHistoryEntry[], search: PriceHistorySearch): PriceHistoryEntry[] {
  const q = (search.q ?? "").trim().toLowerCase();
  const trade = (search.trade ?? "").trim();
  const workType = (search.workType ?? "").trim();
  const business = search.business && search.business !== "all" ? search.business : "";
  const sourceKind = search.sourceKind && search.sourceKind !== "all" ? search.sourceKind : "";
  return rows.filter((row) => {
    if (trade && row.trade !== trade) return false;
    if (workType && row.workType !== workType) return false;
    if (business && row.business !== business) return false;
    if (sourceKind && row.sourceKind !== sourceKind) return false;
    if (!q) return true;
    const blob = `${row.searchText} ${row.summary} ${row.docNumber} ${row.address} ${row.trade} ${row.workType}`.toLowerCase();
    return blob.includes(q);
  });
}

export function priceHistoryFacets(rows: PriceHistoryEntry[], trade = ""): { trades: string[]; workTypes: string[] } {
  const trades = [...new Set(rows.map((row) => row.trade).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const workTypes = [...new Set(rows.filter((row) => !trade || row.trade === trade).map((row) => row.workType).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { trades, workTypes };
}

async function historyQuery(): Promise<Query | null> {
  if (testQuery !== undefined) return testQuery;
  return openLibraryQuery();
}

export async function listPriceHistoryEntries(query?: Query | null): Promise<PriceHistoryEntry[] | null> {
  const db = query === undefined ? await historyQuery() : query;
  if (!db) return null;
  try {
    const rows = await db<HistoryRow>(
      `SELECT entry_key, business, source_kind, doc_number, doc_date, address, trade, work_type, summary,
              amount_ex_gst, amount_inc_gst, in_stats, needs_check, doc_url, pdf_url, search_text
       FROM platform.price_history_entries
       ORDER BY doc_date DESC NULLS LAST, doc_number`,
    );
    return rows.map(asEntry).filter((row): row is PriceHistoryEntry => row !== null);
  } catch {
    return null;
  }
}

export async function priceHistoryHint(text: string, business: Business | "" = "", query?: Query | null): Promise<PriceHistoryHint | null> {
  const rows = await listPriceHistoryEntries(query);
  if (rows && rows.length > 0) {
    const matched = matchPriceHistory(text, rows, business);
    if (matched) return matched;
  }
  const fallback = matchPriceIndex(text, priceIndexSnapshot, business);
  return fallback ? snapshotHint(fallback) : null;
}

export async function searchPriceHistory(search: PriceHistorySearch, query?: Query | null): Promise<PriceHistorySearchResult> {
  const rows = await listPriceHistoryEntries(query);
  if (!rows) {
    const snapshotRows: PriceHistoryEntry[] = priceIndexSnapshot.map((row, index) => ({
      entryKey: `snapshot:${index}`,
      business: row.business === "emporo" ? "emporo" : row.business === "emoro" ? "emoro" : "other",
      sourceKind: "other_company",
      docNumber: "",
      docDate: "",
      address: "",
      trade: "",
      workType: row.workType,
      summary: `${row.sampleCount} past jobs`,
      amountExGst: row.avgExGst,
      amountIncGst: row.avgIncGst,
      inStats: true,
      needsCheck: false,
      docUrl: "",
      pdfUrl: "",
      searchText: `${row.workType} ${row.keywords.join(" ")}`,
    }));
    const filtered = filterPriceHistory(snapshotRows, search);
    return { rows: filtered, stats: priceHistoryStats(filtered), ...priceHistoryFacets(snapshotRows, search.trade), source: "snapshot" };
  }
  const filtered = filterPriceHistory(rows, search);
  return { rows: filtered, stats: priceHistoryStats(filtered), ...priceHistoryFacets(rows, search.trade), source: "history" };
}
