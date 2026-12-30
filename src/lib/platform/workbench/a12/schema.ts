import {readFileSync} from "node:fs";
import {join} from "node:path";
import type {Query} from "@/lib/jobs/queries";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
export const A12_MIGRATION="073_a12_workbench_persistence.sql";
export const A12_FLAG="PLATFORM_WORKBENCH_PERSISTENCE_ENABLED";
export const A12_TABLES=["workbench_a12_state","workbench_sync_cursors","workbench_evidence_events","workbench_calendar_events","workbench_review_items","workbench_slack_parity"] as const;
const triggers=["a12_evidence_no_delete","a12_evidence_no_truncate","a12_review_no_delete","a12_review_no_truncate","a12_parity_immutable","a12_parity_no_truncate"];
export function a12Enabled(env:Record<string,string|undefined>=process.env){return env[A12_FLAG]==="1"}
export async function a12SchemaStatus(query:Query):Promise<"absent"|"partial"|"ready">{
 try{
  const [r]=await query<{tables:number;triggers:number;checksum:string|null;primaryKeys:number}>(`SELECT
    (SELECT count(*)::int FROM unnest($1::text[]) n(name) WHERE to_regclass('platform.'||name) IS NOT NULL) tables,
    (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='platform' AND c.relname=ANY($1) AND t.tgname=ANY($2) AND t.tgenabled IN ('O','A')) triggers,
    (SELECT checksum FROM platform.schema_migrations WHERE migration_id=$3) checksum,
    (SELECT count(*)::int FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='platform' AND t.relname=ANY($1) AND c.contype='p' AND c.convalidated) "primaryKeys"`,[[...A12_TABLES],triggers,A12_MIGRATION]);
  if(!r)return "partial";if(Number(r.tables)===0&&!r.checksum)return "absent";
  return Number(r.tables)===A12_TABLES.length&&Number(r.triggers)===triggers.length&&Number(r.primaryKeys)===A12_TABLES.length&&r.checksum===computeMigrationChecksum(readFileSync(join(process.cwd(),"db/migrations",A12_MIGRATION)))?"ready":"partial";
 }catch{return "partial"}
}
