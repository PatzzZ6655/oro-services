import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { filterSnippets, isLibraryBusiness, isLibraryKind, snippetCategories } from "@/lib/jobs-app/notes-library";
import { isPriceHistoryBusiness, isPriceHistorySourceKind, priceHistoryHint, searchPriceHistory } from "@/lib/jobs-app/price-history";
import { isBusiness } from "@/lib/jobs-app/types";
import { archiveLibrarySnippet, listLibrarySnippets, listPriceIndex, saveLibrarySnippet } from "@/lib/platform/library/store";

export const maxDuration = 30;

function historySearch(input: Record<string, unknown>) {
  return {
    q: typeof input.q === "string" ? input.q : typeof input.query === "string" ? input.query : "",
    trade: typeof input.trade === "string" ? input.trade : "",
    workType: typeof input.workType === "string" ? input.workType : "",
    business: input.business === "all" || isPriceHistoryBusiness(input.business) ? input.business : "all",
    sourceKind: input.sourceKind === "all" || isPriceHistorySourceKind(input.sourceKind) ? input.sourceKind : "all",
  } as const;
}

export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const url = new URL(request.url);
  if (url.searchParams.get("mode") !== "price-history") {
    return jobsJson({ ok: false, error: "bad_request", message: "That action is not available." }, 400);
  }
  const result = await searchPriceHistory(historySearch({
    q: url.searchParams.get("q") ?? "",
    trade: url.searchParams.get("trade") ?? "",
    workType: url.searchParams.get("workType") ?? "",
    business: url.searchParams.get("business") ?? "all",
    sourceKind: url.searchParams.get("sourceKind") ?? "all",
  }));
  return jobsJson({ ok: true, ...result });
}

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const mode = typeof input.mode === "string" ? input.mode : "list";

  if (mode === "list") {
    const rows = await listLibrarySnippets();
    const business = isLibraryBusiness(input.business) ? input.business : "";
    const kind = isLibraryKind(input.kind) ? input.kind : "";
    const filtered = filterSnippets(rows, {
      query: typeof input.query === "string" ? input.query : "",
      category: typeof input.category === "string" ? input.category : "",
      business,
      kind,
      includeArchived: input.includeArchived === true,
    });
    return jobsJson({ ok: true, rows: filtered, categories: snippetCategories(rows.filter((row) => row.active || input.includeArchived === true)) });
  }

  if (mode === "prices") {
    return jobsJson({ ok: true, rows: await listPriceIndex() });
  }

  if (mode === "price") {
    const text = typeof input.text === "string" ? input.text : "";
    const business = isBusiness(input.business) ? input.business : "";
    const hint = await priceHistoryHint(text, business);
    return jobsJson({ ok: true, hint });
  }

  if (mode === "price-history") {
    const result = await searchPriceHistory(historySearch(input));
    return jobsJson({ ok: true, ...result });
  }

  if (mode === "save") {
    const saved = await saveLibrarySnippet({
      id: typeof input.id === "string" ? input.id : "",
      kind: typeof input.kind === "string" ? input.kind : "note",
      business: typeof input.business === "string" ? input.business : "both",
      category: typeof input.category === "string" ? input.category : "",
      tags: Array.isArray(input.tags) ? input.tags.filter((item): item is string => typeof item === "string") : String(input.tags ?? "").split(","),
      title: typeof input.title === "string" ? input.title : "",
      body: typeof input.body === "string" ? input.body : "",
      active: input.active !== false,
    });
    if (!saved) return jobsJson({ ok: false, error: "bad_request", message: "The snippet could not be saved." }, 400);
    return jobsJson({ ok: true, row: saved });
  }

  if (mode === "archive") {
    const id = typeof input.id === "string" ? input.id : "";
    const archived = await archiveLibrarySnippet(id);
    if (!archived) return jobsJson({ ok: false, error: "bad_request", message: "The snippet could not be archived." }, 400);
    return jobsJson({ ok: true });
  }

  return jobsJson({ ok: false, error: "bad_request", message: "That action is not available." }, 400);
}
