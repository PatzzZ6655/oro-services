import "server-only";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {N2_MIGRATION_ID,N2_MIGRATION_SHA256,n2FormalSchemaReady,readN2DatabaseIdentity,n2LoopbackIdentity,n2WorkingIdentity} from "./n2-formal-schema";

const priorIds=[
 "056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql","064_invoice_lifecycle_backfill_audit.sql",
 "065_invoice_lifecycle_backfill.sql","066_invoice_lifecycle_atomic_write.sql","067_a9b2_gmail_anti_duplication.sql",
 "068_phase9b2_stage1_production_gmail.sql","069_phase9b2_stage2cd_session_recovery.sql",
 "070_phase9b2_stage2cd_production_admission.sql","071_a11_link_persistence.sql","072_a11b_formal_quote_pdf.sql",
 "073_a12_workbench_persistence.sql",
] as const;
const protectedTables=["jobs","quotes","invoices","contacts","properties","documents","job_contacts","job_tenants","job_visits","billing_docs","email_outbox","notion_backup_outbox"] as const;
const newTables=["job_source_authority","job_source_alias","job_source_authority_audit","job_calendar_historical_holds","job_source_automation_holds"] as const;
const digest=(s:Buffer)=>createHash("sha256").update(s).digest("hex");
const migration=(name:string)=>readFileSync(join(process.cwd(),"db/migrations",name));
export const expectedN2PriorLedger=()=>priorIds.map(migration_id=>({migration_id,checksum:digest(migration(migration_id))}));
const fail=(reason:string):never=>{throw Error("N2 apply 074 refused: "+reason)};
const hex64=(s:string)=>/^[a-f0-9]{64}$/.test(s);
export type N2ApplyApproval={approvalRef:string;codeSha:string;notBefore:string;notAfter:string;backupVerifiedAt:string;backupCiphertextSha256:string;fenceEvidenceSha256:string};
const windowValid=(a:N2ApplyApproval,now:Date)=>{
 const start=Date.parse(a.notBefore),end=Date.parse(a.notAfter),backup=Date.parse(a.backupVerifiedAt),t=now.getTime();
 return Boolean(a.approvalRef.trim())&&/^[a-f0-9]{40}$/.test(a.codeSha)&&hex64(a.backupCiphertextSha256)&&hex64(a.fenceEvidenceSha256)&&[start,end,backup,t].every(Number.isFinite)&&start<=t&&t<end&&end-start<=3600000&&backup<=t&&t-backup<=1800000;
};
type Fingerprint={table:string;count:number;sha256:string};
async function fingerprint(q:Query):Promise<Fingerprint[]>{
 const result:Fingerprint[]=[];
 for(const table of protectedTables){
   const rows=await q<{n:number;digest:string}>(`SELECT count(*)::int n,encode(sha256(convert_to(coalesce(string_agg(row_digest,'' ORDER BY row_digest),''),'UTF8')),'hex') digest FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') row_digest FROM platform.${table} t) r`);
   const row=rows[0];if(rows.length!==1||!row||!Number.isSafeInteger(row.n)||!hex64(row.digest))fail("protected_fingerprint_"+table);
   result.push({table,count:row.n,sha256:row.digest});
 }
 return result;
}
function same<T>(a:T,b:T){return JSON.stringify(a)===JSON.stringify(b)}
/**
 * CLI/offline migration preparation only; no HTTP route or scheduled caller.
 * An explicit Pat approval, real independently verified encrypted backup,
 * and full runtime drain are external prerequisites; this code checks their
 * supplied evidence scope/window, not the truth of an operator's claim.
 * Never apply job enrolments, changes to data, configuration, or table drops.
 */
export async function applyN2Authority074(query:Query,input:{mode:"fixture-rehearsal"|"working";approval?:N2ApplyApproval;observedCodeSha?:string}){
 const approval=input.approval;
 if(input.mode!=="fixture-rehearsal"&&input.mode!=="working")fail("mode");
 if(input.mode==="working"&&(!approval||approval.codeSha!==input.observedCodeSha||!windowValid(approval,new Date())))fail("approval_window_or_hash");
 const sql=migration(N2_MIGRATION_ID);
 if(digest(sql)!==N2_MIGRATION_SHA256)fail("migration_checksum");
 const beforeLedger=expectedN2PriorLedger();
 return runQueryTransaction(query,async q=>{
  await q("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
  await q("SET LOCAL lock_timeout = '3s'");
  await q("SET LOCAL statement_timeout = '60s'");
  const identity=await readN2DatabaseIdentity(q);
  if(input.mode==="working"?!n2WorkingIdentity(identity):!n2LoopbackIdentity(identity))fail("database_identity");
  if(input.mode==="working"){
    const [clock]=await q<{now:string|Date}>("SELECT clock_timestamp() now");
    if(!clock||!approval||!windowValid(approval,new Date(clock.now)))fail("database_clock_window");
  }
  const [lock]=await q<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('oro-n2-074-authority-registry')) acquired");
  if(!lock?.acquired)fail("migration_lock_busy");
  const ledger=await q<{migration_id:string;checksum:string}>("SELECT migration_id,checksum FROM platform.schema_migrations ORDER BY migration_id");
  if(!same(ledger,beforeLedger))fail("prior_ledger_mismatch");
  // No external network sends are enclosed by this DB lock. The separately
  // verified runtime fence must already have drained those producers.
  await q(`LOCK TABLE ${protectedTables.map(t=>"platform."+t).join(", ")} IN SHARE MODE`);
  const before=await fingerprint(q);
  await q("SET LOCAL oro.n2_apply_approved='1'");
  await q(sql.toString("utf8"));
  const appliedBy=input.mode==="working"?approval!.approvalRef:"isolated-074-fixture";
  await q("SELECT platform.register_schema_migration($1,$2,$3,$4)",[N2_MIGRATION_ID,N2_MIGRATION_SHA256,appliedBy,"N2 registry only; no job enrolled"]);
  if(!await n2FormalSchemaReady(q))fail("formal_schema_postcheck");
  for(const table of newTables){
    const [row]=await q<{n:number}>(`SELECT count(*)::int n FROM platform.${table}`);
    if(row?.n!==0)fail("new_registry_not_empty");
  }
  const after=await fingerprint(q);
  if(!same(before,after))fail("protected_data_changed");
  const final=await q<{migration_id:string;checksum:string}>("SELECT migration_id,checksum FROM platform.schema_migrations ORDER BY migration_id");
  if(!same(final,[...beforeLedger,{migration_id:N2_MIGRATION_ID,checksum:N2_MIGRATION_SHA256}]))fail("post_ledger_mismatch");
  if(!same(identity,await readN2DatabaseIdentity(q)))fail("identity_changed");
  return {migration:N2_MIGRATION_ID,sha256:N2_MIGRATION_SHA256,protectedTables:before.length,protectedUnchanged:true,emptyRegistry:true,ledgerCount:final.length,mode:input.mode};
 });
}
