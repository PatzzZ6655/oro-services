import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";

export const frozenQuoteUpdateMessage = "This quotation has a frozen PDF and online decision link. Download the issued PDF; withdraw the active link before revising, or use a variation for an accepted quotation. Nothing was changed.";

export function formalMutationGuardOn(env: Record<string,string|undefined> = process.env): boolean {
  // Preserve signed versions even if the link-feature flag is rolled back.
  return neonOnlyOn(env) || env.PLATFORM_LINK_PERSISTENCE_ENABLED === "1" || env.PLATFORM_QUOTE_PDF_PAIR_ENABLED === "1";
}

type Ref = { business: Business; jobId: string; number?: string; pageId?: string; docId?: string };

/** Protect the exact frozen source even when a submitted number/page ID is stale.
 * A source document ID alone is sufficient to refuse mutation; it never grants access. */
export async function frozenFormalMutationBlocked(query: Query, input: Ref): Promise<boolean> {
  const [row] = await query<{ blocked: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM platform.quote_links l
       LEFT JOIN platform.quote_formal_pdfs p ON p.quote_link_id=l.id AND p.org_id=l.org_id AND p.business=l.business
       LEFT JOIN platform.quotes q ON q.business=l.business AND q.quote_number=l.quote_id
         AND replace(q.job_id,'-','')=replace(l.job_id,'-','')
       WHERE l.org_id='oro' AND l.status=ANY(ARRAY['draft','published','accepted'])
         AND l.snapshot_json ? 'formalPdf'
         AND (
           ($5<>'' AND p.source_doc_id=$5)
           OR (l.business=$1 AND replace(l.job_id,'-','')=replace($2,'-','')
             AND (($3<>'' AND l.quote_id=$3) OR ($4<>'' AND replace(q.notion_id,'-','')=replace($4,'-',''))))
         )
     ) AS blocked`,
    [input.business,input.jobId,input.number?.trim()??"",input.pageId?.trim()??"",input.docId?.trim()??""],
  );
  if (typeof row?.blocked !== "boolean") throw new Error("Formal quotation authority unavailable.");
  return row.blocked;
}
