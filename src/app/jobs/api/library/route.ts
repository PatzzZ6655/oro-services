import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { filterSnippets, isLibraryBusiness, isLibraryKind, snippetCategories } from "@/lib/jobs-app/notes-library";
import { matchPriceIndex } from "@/lib/jobs-app/price-index";
import { isBusiness } from "@/lib/jobs-app/types";
import { archiveLibrarySnippet, listLibrarySnippets, listPriceIndex, saveLibrarySnippet } from "@/lib/platform/library/store";

export const maxDuration = 30;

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
    const hint = matchPriceIndex(text, await listPriceIndex(), business);
    return jobsJson({ ok: true, hint });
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
