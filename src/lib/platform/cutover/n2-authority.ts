/** N2 offline candidate. It is deliberately not wired into production routes
 * until every reader/writer and external runtime is covered and approved. */
import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { strictPageId, N1OwnershipHold } from "./n1-ownership";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
export type AuthorityPhase="prepared"|"hold"|"promoted";
export type AuthorityRow={job_id:string;business:Business;phase:AuthorityPhase;revision:number;evidence_sha256:string};
const deny=(reason:string):never=>{throw new N1OwnershipHold("n2_"+reason)};
const digest=(v:string)=>/^[0-9a-f]{64}$/.test(v);
const idSql="lower(replace(notion_id,'-',''))";
const validBusiness=(v:string)=>v==="emoro"||v==="emporo";
export async function lookupN2Authority(query:Query,jobId:string,business?:Business):Promise<AuthorityRow|null>{
 const id=strictPageId(jobId);
 if(business!==undefined&&!validBusiness(business))deny("business");
 // Database failure is intentionally not equivalent to an absent row.
 const rows=await query<AuthorityRow>(`SELECT a.job_id,a.business,a.phase,a.revision,a.evidence_sha256
 FROM platform.job_source_authority a
 WHERE a.job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.alias_id=$1 AND l.job_id=a.job_id)`,[id]);
 if(rows.length>1)deny("ambiguous_alias");
 const row=rows[0];if(!row)return null;
 if(!validBusiness(row.business)||(business&&row.business!==business))deny("cross_business");
 if(!["prepared","hold","promoted"].includes(row.phase)||!digest(row.evidence_sha256)||!Number.isSafeInteger(row.revision)||row.revision<1)deny("invalid_registry");
 return row;
}
/** A promoted job can never fall back, even if feature admission is later disabled.
 * Prepared/held identities are unavailable for business writes; legacy read
 * is only admitted through the separately verified existing owner. */
export async function n2Route(query:Query,input:{jobId:string;business:Business;mode:"read"|"write";legacy:()=>Promise<{source:"notion"|"neon";id:string;business:Business}>}){
 const row=await lookupN2Authority(query,input.jobId,input.business);
 if(row?.phase==="promoted"){
  const jobs=await query<{notion_id:string;business:string;inactive:boolean|null}>(`SELECT notion_id,business,inactive FROM platform.jobs WHERE ${idSql}=$1`,[row.job_id]);
  if(jobs.length!==1||jobs[0]!.business!==row.business||jobs[0]!.inactive)deny("promoted_row_unavailable");
  return {source:"neon" as const,id:jobs[0]!.notion_id,business:row.business};
 }
 if(row&&input.mode==="write")deny("prepared_or_held");
 const legacy=await input.legacy();
 if(legacy.business!==input.business)deny("legacy_brand_mismatch");
 if(row&&legacy.source!=="notion")deny("unpromoted_legacy_conflict");
 return legacy;
}
type Transition={jobId:string;business:Business;expectedRevision:number;to:AuthorityPhase;evidenceSha256:string;approvalRef:string;aliases?:string[]};
/** This is a narrow registry state transition, not a production cutover executor.
 * The caller must establish independent source proof and the actual write fence. */
export async function transitionN2Authority(query:Query,input:Transition){
 const id=strictPageId(input.jobId);
 if(!validBusiness(input.business)||!digest(input.evidenceSha256)||!input.approvalRef.trim()||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)deny("invalid_transition");
 const aliases=[...new Set((input.aliases??[]).map(strictPageId).filter(x=>x!==id))].sort();
 return runQueryTransaction(query, async q=>{
  await q("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
  await q("SET LOCAL lock_timeout='3s'");
  const [fixture]=await q<{db:string;host:string|null;neon:string|null}>("SELECT current_database() db,host(inet_server_addr()) host,current_setting('neon.branch_id',true) neon");
  if(!fixture||!/^a2_[0-9a-f]{32}$/.test(fixture.db)||!["127.0.0.1","::1"].includes(fixture.host??"")||fixture.neon)deny("not_isolated_fixture");
  for(const identity of [id,...aliases].sort())await q("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:job:"+identity]);
  const cur=await lookupN2Authority(q,id,input.business);
  if(cur&&cur.job_id!==id)deny("canonical_required");
  if((cur?.revision??0)!==input.expectedRevision)deny("stale_revision");
  if(!cur&&input.to!=="prepared")deny("must_prepare");
  if(cur&&(cur.phase===input.to||cur.phase==="promoted"||(cur.phase==="hold"&&input.to==="promoted")))deny("invalid_transition");
  const jobs=await q<{notion_id:string;business:string;inactive:boolean|null}>(`SELECT notion_id,business,inactive FROM platform.jobs WHERE ${idSql}=$1 FOR UPDATE`,[id]);
  if(jobs.length!==1||jobs[0]!.business!==input.business||jobs[0]!.inactive)deny("target_unverified");
  if(cur&&aliases.length)deny("aliases_initial_only");
  for(const alias of aliases){
   if(await lookupN2Authority(q,alias,input.business))deny("alias_already_registered");
   const collisions=await q(`SELECT notion_id FROM platform.jobs WHERE ${idSql}=$1`,[alias]);
   if(collisions.length)deny("alias_matches_another_job");
  }
  const revision=input.expectedRevision+1;
  if(cur){
   const updated=await q("UPDATE platform.job_source_authority SET phase=$2,revision=$3,evidence_sha256=$4,changed_at=clock_timestamp() WHERE job_id=$1 AND revision=$5 RETURNING job_id",[id,input.to,revision,input.evidenceSha256,input.expectedRevision]);if(updated.length!==1)deny("transition_race");
  }else{
   await q("INSERT INTO platform.job_source_authority(job_id,business,phase,revision,evidence_sha256) VALUES($1,$2,$3,$4,$5)",[id,input.business,input.to,revision,input.evidenceSha256]);
   for(const alias of aliases)await q("INSERT INTO platform.job_source_alias(alias_id,job_id,business) VALUES($1,$2,$3)",[alias,id,input.business]);
  }
  await q("INSERT INTO platform.job_source_authority_audit(job_id,business,revision,from_phase,to_phase,evidence_sha256,approval_ref) VALUES($1,$2,$3,$4,$5,$6,$7)",[id,input.business,revision,cur?.phase??null,input.to,input.evidenceSha256,input.approvalRef]);
  return {job_id:id,business:input.business,phase:input.to,revision,evidence_sha256:input.evidenceSha256};
 });
}
