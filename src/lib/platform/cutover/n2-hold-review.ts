import "server-only";
import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";

export const n2HoldFlows=["intro","completion","pm-review","low-score","chase","pre-visit","keys","quote-approved","depart-reminder","missed-steps","intro-bounce","feedback","warranty-reminder","invoice-reminder"] as const;
export type N2HoldFlow=(typeof n2HoldFlows)[number];
export type N2HoldReview={hold_key:string;job_id:string;source_job_id:string;business:Business;authority_revision:number;authority_evidence_sha256:string;flow:N2HoldFlow;source_event_sha256:string;due_at:string|null;first_observed_at:string};
const digest=(parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const id=(value:string)=>{const canonical=value.trim().toLowerCase().replace(/-/g,"");if(!/^[a-f0-9]{32}$/.test(canonical))throw Error("N2 hold evidence: invalid identity");return canonical};
type CurrentOwner={job_id:string;business:Business;revision:number;evidence_sha256:string};
/** Not yet wired to real producers. The future caller must pass a stable event
 * identity (e.g. visit key, attempt row ID, message ID digest), never body,
 * recipient, address, or account details. No raw event key is stored. */
export async function recordN2HoldEvidence(query:Query,input:{sourceJobId:string;flow:N2HoldFlow;eventIdentity:string;dueAt?:string|null;dryRun?:boolean}){
 if(input.dryRun)return {recorded:false,reason:"dry_run" as const};
 const source=id(input.sourceJobId);
 if(!n2HoldFlows.includes(input.flow)||!input.eventIdentity.trim()||input.eventIdentity.length>1024)throw Error("N2 hold evidence: invalid event");
 const due=input.dueAt?new Date(input.dueAt):null;
 if(due&&!Number.isFinite(due.getTime()))throw Error("N2 hold evidence: invalid due date");
 return runQueryTransaction(query,async q=>{
   await q("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
   const [fixture]=await q<{db:string;host:string|null;neon:string|null}>("SELECT current_database() db,host(inet_server_addr()) host,current_setting('neon.branch_id',true) neon");
   if(!fixture||!/^a2_[0-9a-f]{32}$/.test(fixture.db)||!["127.0.0.1","::1"].includes(fixture.host??"")||fixture.neon)throw Error("N2 hold evidence: not isolated fixture");
   // Same canonical identity is resolved for historical and alias holds. An
   // ambiguous cross-brand revision must fail closed instead of assigning it.
   const rows=await q<CurrentOwner>(`SELECT a.job_id,a.business,a.revision,a.evidence_sha256 FROM platform.job_source_authority a WHERE a.job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.alias_id=$1 AND l.job_id=a.job_id AND l.business=a.business)
    UNION ALL SELECT h.job_id,h.current_business,0,h.evidence_sha256 FROM platform.job_calendar_historical_holds h WHERE h.job_id=$1 AND NOT EXISTS(SELECT 1 FROM platform.job_source_authority a WHERE a.job_id=h.job_id)`,[source]);
   if(rows.length!==1)throw Error("N2 hold evidence: no unique canonical authority");
   const owner=rows[0]!;
   if(!["emoro","emporo"].includes(owner.business)||!Number.isSafeInteger(owner.revision)||owner.revision<0||! /^[a-f0-9]{64}$/.test(owner.evidence_sha256))throw Error("N2 hold evidence: authority invalid");
   const eventSha=digest([input.flow,input.eventIdentity]);
   const key=digest([owner.job_id,source,owner.business,owner.revision,owner.evidence_sha256,input.flow,eventSha,due?.toISOString()??null]);
   const inserted=await q<{hold_key:string}>(`INSERT INTO platform.job_source_automation_holds(hold_key,job_id,source_job_id,business,authority_revision,authority_evidence_sha256,flow,source_event_sha256,due_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (hold_key) DO NOTHING RETURNING hold_key`,[key,owner.job_id,source,owner.business,owner.revision,owner.evidence_sha256,input.flow,eventSha,due?.toISOString()??null]);
   return {recorded:inserted.length===1,reason:inserted.length?"held" as const:"already_seen" as const,key};
 });
}
/** Owner-only future review surface; no external calls, acknowledgement,
 * mutation, or action execution. Use a bounded page and signal truncation. */
export async function listN2HoldEvidence(query:Query,business:Business,limit=100){
 if(!["emoro","emporo"].includes(business)||!Number.isInteger(limit)||limit<1||limit>200)throw Error("N2 hold evidence: invalid filter");
 const rows=await query<N2HoldReview>(`SELECT hold_key,job_id,source_job_id,business,authority_revision,authority_evidence_sha256,flow,source_event_sha256,due_at,first_observed_at FROM platform.job_source_automation_holds WHERE business=$1 ORDER BY first_observed_at DESC,hold_key LIMIT $2`,[business,limit+1]);
 return {items:rows.slice(0,limit),more:rows.length>limit,reviewOnly:true as const};
}

/** The desk receives only operational metadata, never the source or authority
 * hashes, raw events, customer data or queued message body. */
export type DeskN2HoldReview={
 business:Business;
 status:"ready"|"unavailable";
 items:{key:string;jobId:string;flow:N2HoldFlow;dueAt:string|null;observedAt:string}[];
 more:boolean;
};
export async function deskN2HoldReview(query:Query,business:Business):Promise<DeskN2HoldReview>{
 try{
   const r=await listN2HoldEvidence(query,business);
   return {business,status:"ready",more:r.more,items:r.items.map(row=>({key:row.hold_key,jobId:row.job_id,flow:row.flow,dueAt:row.due_at,observedAt:row.first_observed_at}))};
 }catch{
   // Missing table or connectivity is never rendered as "no holds".
   return {business,status:"unavailable",more:false,items:[]};
 }
}

/** Formal successor to the isolated transaction writer. Real cron entry
 * points use stateless Neon HTTP queries. A single data-modifying CTE keeps
 * database identity, ledger identity, canonical ownership and idempotent
 * evidence insertion in the same statement. Never accepts the old branch.
 * It does not approve migration, promotion, sending, or replay. */
import {N2_MIGRATION_ID,N2_MIGRATION_SHA256,N2_PREVIOUS_MIGRATION,N2_PREVIOUS_SHA256,N2_WORKING_TARGET,n2WorkingIdentity,n2LoopbackIdentity,readN2DatabaseIdentity,n2FormalSchemaReady} from "./n2-formal-schema";
export async function recordN2FormalHoldEvidence(query:Query,input:{
 sourceJobId:string;flow:N2HoldFlow;eventIdentity:string;dueAt?:string|null;dryRun?:boolean;
 mode:"working"|"fixture-rehearsal";
}){
 if(input.dryRun)return {recorded:false,reason:"dry_run" as const};
 const source=id(input.sourceJobId);
 if(!n2HoldFlows.includes(input.flow)||!input.eventIdentity.trim()||input.eventIdentity.length>1024)throw Error("N2 formal hold evidence: invalid event");
 const due=input.dueAt?new Date(input.dueAt):null;
 if(due&&!Number.isFinite(due.getTime()))throw Error("N2 formal hold evidence: invalid due date");
 const identity=await readN2DatabaseIdentity(query);
 if(input.mode==="working"?!n2WorkingIdentity(identity):input.mode!=="fixture-rehearsal"||!n2LoopbackIdentity(identity))throw Error("N2 formal hold evidence: target refused");
 if(!await n2FormalSchemaReady(query))throw Error("N2 formal hold evidence: exact schema not verified");
 const eventSha=digest([input.flow,input.eventIdentity]);
 const params=[input.mode,source,input.flow,eventSha,due?.toISOString()??null,N2_WORKING_TARGET.db,N2_WORKING_TARGET.project,N2_WORKING_TARGET.branch,N2_WORKING_TARGET.endpoint,N2_MIGRATION_ID,N2_MIGRATION_SHA256,N2_PREVIOUS_MIGRATION,N2_PREVIOUS_SHA256];
 const result=await query<{admitted:boolean;owner_count:number;hold_key:string|null;inserted:boolean;verified:boolean}>(`WITH db_ok AS (
 SELECT 1 ok WHERE (
 ($1='working' AND current_database()=$6 AND current_setting('neon.project_id',true)=$7 AND current_setting('neon.branch_id',true)=$8 AND current_setting('neon.endpoint_id',true)=$9)
 OR ($1='fixture-rehearsal' AND current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1')
 AND coalesce(current_setting('neon.project_id',true),'')='' AND coalesce(current_setting('neon.branch_id',true),'')='' AND coalesce(current_setting('neon.endpoint_id',true),'')='')
 ) AND EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id=$10 AND checksum=$11)
 AND EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id=$12 AND checksum=$13)
 ), candidates AS (
 SELECT a.job_id,a.business,a.revision,a.evidence_sha256 FROM platform.job_source_authority a
 WHERE a.job_id=$2 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.alias_id=$2 AND l.job_id=a.job_id AND l.business=a.business)
 UNION ALL
 SELECT h.job_id,h.current_business,0,h.evidence_sha256 FROM platform.job_calendar_historical_holds h
 WHERE h.job_id=$2 AND NOT EXISTS(SELECT 1 FROM platform.job_source_authority a WHERE a.job_id=h.job_id)
 ), valid_owner AS (
 SELECT c.* FROM candidates c JOIN db_ok ON true
 WHERE (SELECT count(*) FROM candidates)=1
 AND (SELECT count(*) FROM platform.jobs j WHERE lower(replace(j.notion_id,'-',''))=c.job_id AND j.business=c.business AND NOT coalesce(j.inactive,false))=1
 AND NOT EXISTS(SELECT 1 FROM platform.job_calendar_historical_holds h WHERE h.job_id=c.job_id AND h.current_business<>c.business)
 ), keyed AS (
 SELECT v.*,encode(sha256(convert_to(jsonb_build_array(v.job_id,$2::text,v.business,v.revision,v.evidence_sha256,$3::text,$4::text,$5::text)::text,'UTF8')),'hex') hold_key FROM valid_owner v
 ), inserted AS (
 INSERT INTO platform.job_source_automation_holds(hold_key,job_id,source_job_id,business,authority_revision,authority_evidence_sha256,flow,source_event_sha256,due_at)
 SELECT k.hold_key,k.job_id,$2,k.business,k.revision,k.evidence_sha256,$3,$4,$5::timestamptz FROM keyed k
 ON CONFLICT(hold_key) DO NOTHING RETURNING hold_key
 )
 SELECT EXISTS(SELECT 1 FROM db_ok) admitted,(SELECT count(*)::int FROM valid_owner) owner_count,
 (SELECT hold_key FROM keyed) hold_key,EXISTS(SELECT 1 FROM inserted) inserted,
 (EXISTS(SELECT 1 FROM inserted) OR EXISTS(
 SELECT 1 FROM platform.job_source_automation_holds h JOIN keyed k ON k.hold_key=h.hold_key
 WHERE h.job_id=k.job_id AND h.source_job_id=$2 AND h.business=k.business
 AND h.authority_revision=k.revision AND h.authority_evidence_sha256=k.evidence_sha256
 AND h.flow=$3 AND h.source_event_sha256=$4 AND h.due_at IS NOT DISTINCT FROM $5::timestamptz
 )) verified`,params);
 const r=result[0];
 if(result.length!==1||!r?.admitted||r.owner_count!==1||!r.hold_key||!r.verified)throw Error("N2 formal hold evidence: atomic admission or verification refused");
 return {recorded:r.inserted,reason:r.inserted?"held" as const:"already_seen" as const,key:r.hold_key};
}
