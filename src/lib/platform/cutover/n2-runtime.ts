import "server-only";
/** N2 production admission is explicit. A deployed candidate and an empty 074
 * registry do not opt ordinary work into N2. Once admitted, schema/identity
 * checks fail closed. The activation flag must remain enabled after enrolment;
 * never unset it or roll back code while an authority row exists. */
import type { Query } from "@/lib/jobs/queries";
import {openBillingQuery} from "@/lib/platform/billing/quote-store";
import {N2_IDENTITY_SQL,n2WorkingIdentity,n2LoopbackIdentity,n2FormalSchemaReady,type N2DatabaseIdentity} from "./n2-formal-schema";
import {testBranchId} from "@/lib/platform/automations/types";
import type {Business} from "@/lib/jobs-app/types";
const held=(reason:string):never=>{throw Error("N2 runtime hold: "+reason)};
export const n2Required=(env:object=process.env)=>(env as {PLATFORM_N2_AUTHORITY_REQUIRED?:string}).PLATFORM_N2_AUTHORITY_REQUIRED==="1";
export async function n2SchemaInstalled(query:Query,env:object=process.env):Promise<boolean>{
 const rows=await query<N2DatabaseIdentity&{authority:boolean;aliases:boolean;audit:boolean;historical:boolean;ledger:boolean;holds?:boolean}>(`SELECT
 to_regclass('platform.job_source_authority') IS NOT NULL authority,
 to_regclass('platform.job_source_alias') IS NOT NULL aliases,
 to_regclass('platform.job_source_authority_audit') IS NOT NULL audit,
 to_regclass('platform.job_calendar_historical_holds') IS NOT NULL historical,
 to_regclass('platform.schema_migrations') IS NOT NULL ledger,
 to_regclass('platform.job_source_automation_holds') IS NOT NULL holds,
 ${N2_IDENTITY_SQL}`);
 const row=rows[0];
 if(rows.length!==1||!row||[row.authority,row.aliases,row.audit,row.historical,row.ledger].some(v=>typeof v!=="boolean"))held("schema_probe_incomplete");
 const count=[row!.authority,row!.aliases,row!.audit,row!.historical].filter(Boolean).length;
 const actual=n2WorkingIdentity(row);
 const fixture=n2LoopbackIdentity(row);
 const production=(env as {NODE_ENV?:string}).NODE_ENV==="production";
 if(row.branch&&!actual)held("wrong_database_identity");
 if(production&&!actual&&!fixture)held("database_identity_unverified");
 if(count===4){
  if(fixture)return true; // historical isolated rehearsal schemas only
  if(!actual)held("database_identity_unverified");
  if(row.holds!==true||!row.ledger||!await n2FormalSchemaReady(query))held("formal_schema_unverified");
  return true;
 }
 if(count!==0||row.holds===true||n2Required(env))held("schema_missing_or_partial");
 if(row!.ledger){
  const result=await query<{n:number}>(`SELECT count(*)::int n FROM platform.schema_migrations WHERE migration_id ~ '^[0-9]+_n2_authority_registry[.]sql$'`);
  if(result.length!==1||typeof result[0]?.n!=="number")held("ledger_unverified");
  if(result[0]!.n>0)held("registry_removed_after_migration");
 }else if((env as {NODE_ENV?:string}).NODE_ENV==="production")held("ledger_missing");
 return false;
}
/** Distinguish an installed but empty registry from actual authority. No
 * automatic activation; an empty registry must not replace legacy lists, copy,
 * financial or automation paths even with admission configured. */
async function n2HasAuthority(query:Query):Promise<boolean>{
 const rows=await query<{active:boolean}>(`SELECT (EXISTS(SELECT 1 FROM platform.job_source_authority) OR EXISTS(SELECT 1 FROM platform.job_calendar_historical_holds) OR EXISTS(SELECT 1 FROM platform.job_source_alias)) AS active`);
 if(rows.length!==1||typeof rows[0]?.active!=="boolean")held("authority_presence_unverified");
 return rows[0]!.active;
}
export async function openN2Runtime(query?:Query|null,env:object=process.env):Promise<Query|null>{
 // Critical: neither NODE_ENV=production nor a configured database is consent
 // to N2. Off means no connection, no probe, and no legacy-path changes.
 if(!n2Required(env))return null;
 let q=query;
 if(q===undefined){
  const opened=await openBillingQuery();
  if(!opened||opened.branch!==testBranchId)held("database_unavailable_or_wrong_branch");
  q=opened!.query;
 }
 if(!q)held("database_unavailable");
 if(!await n2SchemaInstalled(q!,env))held("schema_missing_or_partial");
 return await n2HasAuthority(q!)?q!:null;
}
/** Global projections (Desk, Today, OpenClaw, docs) have a separate explicit
 * activation. Never return stale legacy lists for enrolled rows: a mismatched
 * rollout holds rather than silently downgrades. Enable and validate both
 * flags with an empty registry before any real enrolment. */
export const n2AggregatesEnabled=(env:object=process.env)=>(env as {PLATFORM_N2_AGGREGATES_ENABLED?:string}).PLATFORM_N2_AGGREGATES_ENABLED==="1";
export async function openN2AggregateRuntime(query?:Query|null,env:object=process.env):Promise<Query|null>{
 const q=await openN2Runtime(query,env);
 if(q&&!n2AggregatesEnabled(env))held("aggregate_activation_required");
 return q;
}
/** Scope the N2 job-specific changes to registered or held identities only. */
export async function openN2JobRuntime(input:{jobId:string;business?:Business;query?:Query|null;env?:object}):Promise<Query|null>{
 const q=await openN2Runtime(input.query,input.env??process.env);if(!q)return null;
 const {lookupN2Authority}=await import("./n2-authority");
 const row=await lookupN2Authority(q,input.jobId,input.business);
 const history=await q("SELECT job_id FROM platform.job_calendar_historical_holds WHERE job_id=$1",[canonical(input.jobId)]);
 return row||history.length?q:null;
}
const canonical=(value:string)=>{const compact=value.trim().toLowerCase().replace(/-/g,"");if(!/^[0-9a-f]{32}$/.test(compact))held("invalid_job_identity");return compact};
export async function assertN2CalendarJob(query:Query,input:{jobId:string;business?:Business}){
 const id=canonical(input.jobId);
 const rows=await query<{job_id:string;original_business:string;current_business:string;event_id:string}>(`SELECT h.job_id,h.original_business,h.current_business,h.event_id FROM platform.job_calendar_historical_holds h
 WHERE h.job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias a WHERE a.alias_id=$1 AND a.job_id=h.job_id)`,[id]);
 if(rows.length)held("historical_calendar_job_requires_review");
 // Also stop prepared/held jobs even if they have no historical event.
 const {lookupN2Authority}=await import("./n2-authority");
 const row=await lookupN2Authority(query,id,input.business);
 if(row&&row.phase!=="promoted")held("prepared_or_held");
 if(row&&row.job_id!==id)held("canonical_job_required");
}
export async function assertN2CalendarEvent(query:Query,eventId:string){
 if(!eventId.trim())return;
 const rows=await query("SELECT job_id FROM platform.job_calendar_historical_holds WHERE event_id=$1",[eventId.trim()]);
 if(rows.length)held("historical_calendar_event_immutable");
}
/** Outbox rows may have been queued before authority changed. Resolve their
 * authoritative job link again immediately before replay; never trust the
 * payload's brand or a single shared contact as sufficient proof. */
export async function n2BackupHeld(query:Query,input:{kind:string;notionId:string;business?:string}):Promise<boolean>{
 const id=input.notionId.trim().toLowerCase().replace(/-/g,"");
 if(!id)return true;
 let jobs:{job_id:string|null}[];
 switch(input.kind){
 case "job": jobs=[{job_id:id}];break;
 case "quote": jobs=await query("SELECT job_id FROM platform.quotes WHERE lower(replace(notion_id,'-',''))=$1",[id]);break;
 case "invoice": jobs=await query("SELECT job_id FROM platform.invoices WHERE lower(replace(notion_id,'-',''))=$1",[id]);break;
 case "visit": jobs=await query("SELECT job_id FROM platform.job_visits WHERE lower(replace(id,'-',''))=$1",[id]);break;
 case "warranty": jobs=await query("SELECT job_id FROM platform.warranties WHERE lower(replace(notion_id,'-',''))=$1",[id]);break;
 case "flourish": jobs=await query("SELECT job_id FROM platform.flourish_quotes WHERE lower(replace(id::text,'-',''))=$1 OR lower(replace(notion_page_id,'-',''))=$1",[id]);break;
 case "contact": jobs=await query("SELECT job_id FROM platform.job_contacts WHERE lower(replace(contact_id,'-',''))=$1 UNION SELECT job_id FROM platform.job_tenants WHERE lower(replace(id,'-',''))=$1",[id]);break;
 default:return true;
 }
 if(!jobs.length||jobs.some(x=>!x.job_id))return true;
 for(const j of jobs){
  const jid=canonical(j.job_id!);
  const row=await query("SELECT job_id FROM platform.job_source_authority a WHERE job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.alias_id=$1 AND l.job_id=a.job_id)",[jid]);
  const historic=await query("SELECT job_id FROM platform.job_calendar_historical_holds WHERE job_id=$1",[jid]);
  if(row.length||historic.length)return true;
 }
 return false;
}
/** Legacy broad edit/archive handlers cannot safely act on enrolled jobs;
 * preserve original data and require the purpose-specific audited path. */
export async function assertN2LegacyJobAction(query:Query,input:{jobId:string;business?:Business}){
 const id=canonical(input.jobId);
 const {lookupN2Authority}=await import("./n2-authority");
 const row=await lookupN2Authority(query,id,input.business);
 const historical=await query("SELECT job_id FROM platform.job_calendar_historical_holds WHERE job_id=$1",[id]);
 if(row||historical.length)held("registered_job_requires_reviewed_action");
}
