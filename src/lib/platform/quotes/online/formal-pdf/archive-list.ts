import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";
import {openA11PersistentQuery} from "@/lib/platform/persistent-links/runtime";
import {formalPdfEnabled,formalPdfSchemaReady} from "./schema";
export type FormalArchiveItem={id:string;quoteNumber:string;status:string;publishedAt:string;pdfPath:string};
export async function readFormalArchives(query:Query,business:Business,jobId:string):Promise<FormalArchiveItem[]>{
 const rows=await query<{id:string;quote_number:string;status:string;published_at:string|Date}>(`SELECT q.id::text AS id,q.quote_id AS quote_number,q.status,q.published_at
 FROM platform.quote_links q JOIN platform.quote_formal_pdfs p ON p.quote_link_id=q.id AND p.org_id=q.org_id AND p.business=q.business AND p.snapshot_hash=q.snapshot_hash
 WHERE q.org_id='oro' AND q.business=$1 AND replace(q.job_id,'-','')=replace($2,'-','') AND q.published_at IS NOT NULL
 ORDER BY q.published_at DESC,q.id DESC`,[business,jobId]);
 return rows.map(r=>({id:r.id,quoteNumber:r.quote_number,status:r.status,publishedAt:new Date(r.published_at).toISOString(),pdfPath:"/jobs/api/quotes/online/formal/pdf?id="+encodeURIComponent(r.id)}));
}
export async function listFormalArchives(business:Business,jobId:string):Promise<FormalArchiveItem[]>{
 if(!formalPdfEnabled())return [];
 const query=await openA11PersistentQuery();if(!await formalPdfSchemaReady(query))throw new Error("Formal PDF archive unavailable");
 return readFormalArchives(query,business,jobId);
}
