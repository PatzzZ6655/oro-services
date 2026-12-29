import {readFileSync} from "node:fs";
import {join} from "node:path";
import type {Query} from "@/lib/jobs/queries";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
export const FORMAL_PDF_MIGRATION="072_a11b_formal_quote_pdf.sql";
export const FORMAL_PDF_FLAG="PLATFORM_QUOTE_PDF_PAIR_ENABLED";
export function formalPdfEnabled(env:Record<string,string|undefined>=process.env){return env[FORMAL_PDF_FLAG]==="1"}
export async function formalPdfSchemaReady(query:Query):Promise<boolean>{
  try {
    const [r]=await query<{checksum:string;triggers:number;constraints:number;deferred:boolean}>(`SELECT
      (SELECT checksum FROM platform.schema_migrations WHERE migration_id=$1) checksum,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='platform' AND NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND
       ((c.relname='quote_formal_pdfs' AND t.tgname=ANY(ARRAY['a11b_pdf_insert_guard','a11b_pdf_immutable','a11b_pdf_no_truncate']))
       OR (c.relname='quote_links' AND t.tgname='a11b_link_pdf_required'))) triggers,
      (SELECT count(*)::int FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
       WHERE n.nspname='platform' AND t.relname='quote_formal_pdfs' AND c.convalidated AND c.conname=ANY(ARRAY['a11b_pdf_parent','a11b_pdf_bytes'])) constraints,
      EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='platform.quote_links'::regclass AND tgname='a11b_link_pdf_required' AND tgdeferrable AND tginitdeferred AND tgenabled IN ('O','A')) deferred`,[FORMAL_PDF_MIGRATION]);
    return !!r&&r.checksum===computeMigrationChecksum(readFileSync(join(process.cwd(),"db/migrations",FORMAL_PDF_MIGRATION)))&&Number(r.triggers)===4&&Number(r.constraints)===2&&r.deferred===true;
  }catch{return false}
}
