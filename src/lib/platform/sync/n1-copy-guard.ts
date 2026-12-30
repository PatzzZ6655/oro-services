import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { N1OwnershipHold, strictPageId } from "@/lib/platform/cutover/n1-ownership";
import { melbourneCreatedDay, ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { n2SchemaInstalled } from "@/lib/platform/cutover/n2-runtime";
import { lookupN2Authority } from "@/lib/platform/cutover/n2-authority";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";

type Row={id:string;business:string;job_id?:string|null;created_at?:string|Date|null;native_source?:string|null;inactive?:boolean|null};
type Kind="job"|"quote"|"invoice"|"visit";
const canon=(s:string)=>strictPageId(s);
const stamp=(v:unknown)=>v instanceof Date?v.toISOString():typeof v==="string"?v.trim():"";
async function lock(query:Query,keys:string[]){
  for(const key of [...new Set(keys)].sort())await query("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:"+key]);
}
async function jobRows(query:Query,id:string):Promise<Row[]>{
 return query<Row>(`SELECT notion_id AS id,business,notion_created_at AS created_at,native_source,inactive FROM platform.jobs WHERE lower(replace(notion_id,'-',''))=$1 FOR UPDATE`,[id]);
}
async function nativeViaAlias(query:Query,id:string):Promise<Row[]>{
 return query<Row>(`SELECT j.notion_id AS id,j.business,j.notion_created_at AS created_at,j.native_source,j.inactive FROM platform.jobs j JOIN platform.job_edits e ON lower(replace(e.job_id,'-',''))=lower(replace(j.notion_id,'-','')) WHERE e.action='notion-page-id' AND lower(replace(trim(e.before_text),'-',''))=$1 AND j.native_source='native' FOR UPDATE OF j`,[id]);
}
function validate(rows:Row[],business:Business){
 if(rows.length>1)throw new N1OwnershipHold("duplicate_normalized_identity");
 if(rows.some(r=>r.business!==business))throw new N1OwnershipHold("cross_business_copy");
 return rows[0];
}
function knownCreation(row:Row,sourceCreated?:string){
 const current=stamp(row.created_at);
 if(!melbourneCreatedDay(current))throw new N1OwnershipHold("unknown_job_creation");
 if(sourceCreated&&melbourneCreatedDay(sourceCreated)!==melbourneCreatedDay(current))throw new N1OwnershipHold("job_creation_disagrees");
 return current;
}
/** Call in the same connection-bound transaction as the actual insert/update
 * and cursor advance. Never infer legacy ownership from a failed query. */
export async function guardN1Copy(input:{query:Query;kind:Kind;business:Business;id:string;jobId?:string;sourceCreated?:string;env?:object}):Promise<{skip:boolean;id:string;jobId?:string}>{
 const {query,kind,business}=input,id=canon(input.id),jobId=kind==="job"?id:canon(input.jobId??"");
 await lock(query,["job:"+jobId,kind+":"+id]);
 if(await n2SchemaInstalled(query,input.env??process.env)){
  const registered=await lookupN2Authority(query,jobId,business);
  if(registered)return {skip:true,id,jobId:registered.job_id};
 }
 const aliases=await nativeViaAlias(query,jobId);
 const mapped=validate(aliases,business);
 const rows=await jobRows(query,jobId);
 const existing=validate(rows,business);
 if(mapped||existing?.native_source==="native")return {skip:true,id:existing?.id??id,jobId:mapped?.id??existing?.id};
 const primary=neonPrimaryOn(input.env??process.env);
 if(kind==="job"){
  if(!melbourneCreatedDay(input.sourceCreated))throw new N1OwnershipHold("unknown_source_creation");
  if(existing) {
   const date=knownCreation(existing,input.sourceCreated);
   if(primary&&ownDatabaseForCreatedAt(date))return {skip:true,id:existing.id};
   return {skip:false,id:existing.id};
  }
  if(primary&&ownDatabaseForCreatedAt(input.sourceCreated))throw new N1OwnershipHold("missing_neon_owned_job");
  return {skip:false,id};
 }
 if(!existing)throw new N1OwnershipHold("unknown_parent_job");
 const parentDate=knownCreation(existing);
 if(existing.inactive)throw new N1OwnershipHold("inactive_parent_job");
 let target:Row[];
 if(kind==="visit"){
  target=await query<Row>(`SELECT v.id,v.job_id,j.business FROM platform.job_visits v LEFT JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(v.job_id,'-','')) WHERE lower(replace(v.id,'-',''))=$1 FOR UPDATE OF v`,[id]);
 }else{
  // kind is a closed union; no caller-supplied SQL identifiers.
  target=kind==="quote"?await query<Row>("SELECT notion_id AS id,business,job_id FROM platform.quotes WHERE lower(replace(notion_id,'-',''))=$1 FOR UPDATE",[id]):await query<Row>("SELECT notion_id AS id,business,job_id FROM platform.invoices WHERE lower(replace(notion_id,'-',''))=$1 FOR UPDATE",[id]);
 }
 const row=validate(target,business);
 if(row&&canon(row.job_id??"")!==canon(existing.id))throw new N1OwnershipHold("parent_link_disagrees");
 if(primary&&ownDatabaseForCreatedAt(parentDate)){
  if(!row)throw new N1OwnershipHold("missing_neon_owned_child");
  return {skip:true,id:row.id,jobId:existing.id};
 }
 return {skip:false,id:row?.id??id,jobId:existing.id};
}
