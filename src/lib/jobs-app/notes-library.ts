import type { Business } from "@/lib/jobs-app/types";

export type LibraryKind = "clause" | "wording" | "note";
export type LibraryBusiness = Business | "both";

export type LibrarySnippet = {
  id: string;
  kind: LibraryKind;
  business: LibraryBusiness;
  category: string;
  tags: string[];
  title: string;
  body: string;
  sourceNotionId: string;
  active: boolean;
  meta: Record<string, unknown>;
};

export type SnippetFilter = {
  query?: string;
  category?: string;
  business?: LibraryBusiness | "";
  kind?: LibraryKind | "";
  includeArchived?: boolean;
};

export const bathroomSeedSnippets: readonly Omit<LibrarySnippet, "id">[] = [
  {
    kind: "note",
    business: "both",
    category: "Bathroom leak / moisture",
    tags: ["bathroom", "leak", "testing", "moisture"],
    title: "Bathroom leak testing results",
    body: "Testing results: Moisture readings, visual inspection, and leak testing were recorded at the time of attendance. These results describe the conditions found on that visit. They are not a guarantee that concealed areas, later weather, or later use will show the same readings.",
    sourceNotionId: "seed:bathroom-testing",
    active: true,
    meta: {},
  },
  {
    kind: "note",
    business: "both",
    category: "Bathroom leak / moisture",
    tags: ["bathroom", "moisture", "historical", "active"],
    title: "Historical and active moisture",
    body: "Historical and active moisture: Staining, elevated readings, or damaged finishes can remain after a leak has stopped. This note records whether moisture appeared active at the time of inspection. Further opening-up, drying, or repair of concealed damage is excluded unless listed.",
    sourceNotionId: "seed:bathroom-moisture",
    active: true,
    meta: {},
  },
  {
    kind: "note",
    business: "both",
    category: "Bathroom leak / moisture",
    tags: ["bathroom", "leak", "scope", "exclusion"],
    title: "Bathroom leak out of scope",
    body: "Out of scope: This document covers only the bathroom leak and moisture items listed. Making good of surrounding finishes, cabinetry, flooring outside the listed area, and later investigation of a different leak source are excluded unless separately accepted.",
    sourceNotionId: "seed:bathroom-scope",
    active: true,
    meta: {},
  },
  {
    kind: "note",
    business: "both",
    category: "Bathroom leak / moisture",
    tags: ["apartment", "shared wall", "common property", "moisture"],
    title: "Apartment shared walls",
    body: "Apartment shared walls: In an apartment, moisture can travel through shared walls, floors, or the lot above or beside this one. Work is limited to the areas listed inside this lot. Investigation or repair of neighbouring lots, common property, or the owners corporation is excluded unless listed. The customer or agent is responsible for any owners corporation notice.",
    sourceNotionId: "seed:bathroom-apartment",
    active: true,
    meta: {},
  },
  {
    kind: "note",
    business: "both",
    category: "Bathroom leak / moisture",
    tags: ["waterproofing", "AS 3740", "bathroom", "shower"],
    title: "AS 3740 waterproofing",
    body: "AS 3740 waterproofing: Where waterproofing is listed, it is limited to the wet-area surfaces described and is intended to meet AS 3740 for those areas. Waterproofing of adjoining rooms, existing membranes outside the listed area, and later damage from failed silicone or grout maintenance are excluded unless listed. Keep silicone and grout in good condition in line with the manufacturer's guidance. This does not affect any right or consumer guarantee that cannot legally be excluded.",
    sourceNotionId: "seed:bathroom-as3740",
    active: true,
    meta: {},
  },
];

export function isLibraryKind(value: unknown): value is LibraryKind {
  return value === "clause" || value === "wording" || value === "note";
}

export function isLibraryBusiness(value: unknown): value is LibraryBusiness {
  return value === "emoro" || value === "emporo" || value === "both";
}

export function seedSnippetRows(): LibrarySnippet[] {
  return bathroomSeedSnippets.map((row, index) => ({ ...row, id: `seed-${index + 1}` }));
}

export function snippetMatchesBusiness(row: Pick<LibrarySnippet, "business">, business: LibraryBusiness | ""): boolean {
  if (!business || business === "both") return true;
  return row.business === "both" || row.business === business;
}

export function filterSnippets(rows: readonly LibrarySnippet[], filter: SnippetFilter = {}): LibrarySnippet[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const category = (filter.category ?? "").trim().toLowerCase();
  return rows.filter((row) => {
    if (!filter.includeArchived && !row.active) return false;
    if (filter.kind && row.kind !== filter.kind) return false;
    if (!snippetMatchesBusiness(row, filter.business ?? "")) return false;
    if (category && row.category.toLowerCase() !== category) return false;
    if (!query) return true;
    const haystack = `${row.title} ${row.body} ${row.category} ${row.tags.join(" ")}`.toLowerCase();
    return haystack.includes(query);
  });
}

export function snippetCategories(rows: readonly LibrarySnippet[]): string[] {
  return [...new Set(rows.map((row) => row.category.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right));
}

/** Display label only. Stored category text is not changed. */
export function categoryDisplayLabel(category: string): string {
  const text = category.trim().replace(/\s+/g, " ");
  if (!text) return "Uncategorised";
  return text.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function categoryGroupKey(category: string): string {
  return categoryDisplayLabel(category).toLowerCase();
}

/** Append a snippet without wiping text that is already in the note. */
export function insertSnippetText(existing: string, snippet: string): string {
  const text = snippet.trim();
  if (!text) return existing;
  if (existing.includes(text)) return existing;
  return existing.trim() ? `${existing.trim()}\n${text}` : text;
}

export function insertSnippetNotes(notes: readonly string[], snippet: string): string[] {
  const next = notes.slice(0, 3);
  while (next.length < 3) next.push("");
  const text = snippet.trim();
  if (!text) return next;
  if (next.some((note) => note.includes(text))) return next;
  const empty = next.findIndex((note) => note.trim() === "");
  if (empty >= 0) next[empty] = text;
  else next[2] = insertSnippetText(next[2] ?? "", text);
  return next;
}

export function libraryBusinessFromBrand(brand: string): LibraryBusiness {
  if (brand === "Emoro Building" || brand === "Emoro" || brand === "emoro") return "emoro";
  if (brand === "Emporo Plumbing" || brand === "Emporo" || brand === "emporo") return "emporo";
  return "both";
}

export function clauseBusinessFromApplies(applies: readonly string[]): LibraryBusiness {
  const emoro = applies.includes("Emoro");
  const emporo = applies.includes("Emporo");
  if (emoro && !emporo) return "emoro";
  if (emporo && !emoro) return "emporo";
  return "both";
}
