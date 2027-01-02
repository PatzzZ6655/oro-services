import type { Query } from "@/lib/jobs/queries";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const A11_LINK_MIGRATION_ID = "071_a11_link_persistence.sql";
export const A11_LINK_TABLES = ["quote_links","quote_otp_challenges","quote_acceptance_audit","booking_cards","booking_reschedule_requests"] as const;
const triggers = [
  ["quote_acceptance_audit","a11_quote_audit_immutable"],
  ["quote_acceptance_audit","a11_quote_audit_no_truncate"],
  ["quote_acceptance_audit","a11_audit_insert_guard"],
  ["quote_links","a11_quote_identity_guard"],
  ["quote_links","a11_quote_terminal_audit"],
  ["quote_otp_challenges","a11_otp_guard"],
  ["quote_otp_challenges","a11_otp_insert_guard"],
  ["booking_cards","a11_booking_identity_guard"],
  ["booking_cards","a11_booking_pending_consistency"],
  ["booking_reschedule_requests","a11_request_no_delete"],
  ["booking_reschedule_requests","a11_request_no_truncate"],
  ["booking_reschedule_requests","a11_request_evidence_guard"],
  ["booking_reschedule_requests","a11_request_pending_consistency"],
] as const;
const constraintNames=["a11_quote_parent_identity","a11_booking_parent_identity","a11_otp_parent_identity","a11_audit_parent_identity","a11_request_parent_identity","a11_quote_hash_shape","a11_otp_hash_shape","a11_booking_hash_shape","a11_slots_shape"];
const indexNames=["a11_quote_one_active","a11_otp_one_open","a11_audit_one_decision","a11_booking_one_active_slot","a11_booking_one_pending"];

export type A11SchemaStatus="absent"|"partial"|"ready"|"error";
export async function detectA11LinkSchemaStatus(query:Query):Promise<A11SchemaStatus>{
  try {
    const tableRows=await query<{present:boolean}>(`SELECT to_regclass('platform.'||name) IS NOT NULL AS present
      FROM unnest($1::text[]) AS expected(name)`,[[...A11_LINK_TABLES]]);
    if(tableRows.length!==A11_LINK_TABLES.length) return "error";
    const count=tableRows.filter(r=>r.present===true).length;
    if(count===0) return "absent";
    if(count!==A11_LINK_TABLES.length) return "partial";
    const checks=await query<{triggers:number;constraints:number;indexes:number;planned:boolean;deferred:number}>(`
      SELECT
       (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN unnest($1::text[],$2::text[]) AS expected(relation,name) ON expected.relation=c.relname AND expected.name=t.tgname
        WHERE n.nspname='platform' AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')) AS triggers,
       (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname='platform' AND convalidated AND conname=ANY($3::text[])) AS constraints,
       (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='platform' AND i.indisvalid AND i.indisready AND i.indisunique AND c.relname=ANY($4::text[])) AS indexes,
       EXISTS(SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='platform' AND c.relname='booking_cards' AND a.attname='first_notification_planned_at' AND a.attnum>0 AND NOT a.attisdropped AND a.atttypid='timestamp with time zone'::regtype) AS planned,
       (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='platform' AND t.tgname=ANY($5::text[]) AND t.tgdeferrable AND t.tginitdeferred AND t.tgenabled IN ('O','A')) AS deferred
    `,[triggers.map(x=>x[0]),triggers.map(x=>x[1]),constraintNames,indexNames,["a11_quote_terminal_audit","a11_booking_pending_consistency","a11_request_pending_consistency"]]);
    const c=checks[0];return c&&Number(c.triggers)===triggers.length&&Number(c.constraints)===constraintNames.length&&Number(c.indexes)===indexNames.length&&c.planned===true&&Number(c.deferred)===3?"ready":"partial";
  } catch {return "error";}
}

export async function a11LedgerReady(query:Query):Promise<boolean>{
  try {
    const rows=await query<{migration_id:string;checksum:string}>("SELECT migration_id,checksum FROM platform.schema_migrations WHERE migration_id=ANY($1::text[])",[["070_phase9b2_stage2cd_production_admission.sql",A11_LINK_MIGRATION_ID]]);
    if(rows.length!==2) return false;
    for(const row of rows) {
      const expected=computeMigrationChecksum(readFileSync(join(process.cwd(),"db/migrations",row.migration_id)));
      if(row.checksum!==expected) return false;
    }
    return await detectA11LinkSchemaStatus(query)==="ready";
  } catch {return false;}
}
