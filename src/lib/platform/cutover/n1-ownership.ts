import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { platformSources } from "@/lib/platform/catalog";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";
import { melbourneCreatedDay, ownDatabaseForCreatedAt } from "./cutoff";
import { neonOnlyOn, neonPrimaryOn } from "./flags";

export class N1OwnershipHold extends Error {
  readonly reason:string;
  constructor(reason:string) { super("Notion exit safety hold: " + reason); this.reason=reason; }
}
export function strictPageId(value: string | null | undefined): string {
  const s=(value??"").trim().toLowerCase();
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(s)) throw new N1OwnershipHold("invalid_identity");
  return s.replace(/-/g,"");
}
const idSql="lower(replace(notion_id, '-', ''))";
const cmp=(v:unknown)=>v instanceof Date?v.toISOString():typeof v==="string"?v.trim():"";
type OwnershipRow={notion_id:string;business:string;notion_created_at:string|Date|null;native_source:string|null;inactive:boolean|null};
export type N1Owner={source:"neon"|"notion";id:string;business:Business;createdAt:string};
export async function n1Query(query?:Query|null):Promise<Query>{
  if(query!==undefined){if(!query)throw new N1OwnershipHold("database_unavailable");return query}
  const opened=await openBillingQuery();
  if(!opened||opened.branch!==testBranchId)throw new N1OwnershipHold("database_unavailable");
  return opened.query;
}
function checkedBrand(value:unknown):Business{
  if(value!=="emoro"&&value!=="emporo")throw new N1OwnershipHold("unknown_business");
  return value;
}
function notionParentBusiness(parent:unknown):Business{
  const p=parent as {data_source_id?:unknown;database_id?:unknown}|null;
  if(!p)throw new N1OwnershipHold("unknown_notion_parent");
  const ids=[p.data_source_id,p.database_id].filter((x):x is string=>typeof x==="string");
  // Known source and database IDs from the two Notion job collections. Never infer from a title.
  const known:Record<Business,string[]>={emoro:[platformSources.emoro.jobs,"ff0862553e2c4e2ba462fe183e32b1ba"],emporo:[platformSources.emporo.jobs,"38c91037f9ca80fda313d6833c2e589d"]};
  const brands=(["emoro","emporo"] as const).filter(b=>ids.some(id=>known[b].some(k=>k.replace(/-/g,"").toLowerCase()===id.replace(/-/g,"").toLowerCase())));
  if(brands.length!==1)throw new N1OwnershipHold("unknown_notion_parent");
  return brands[0]!;
}
type FetchLike=(input:string,init?:RequestInit)=>Promise<Response>;
export async function readN1NotionIdentity(jobId:string,fetchImpl:FetchLike=fetch,env:object=process.env){
  const id=strictPageId(jobId);
  const token=(env as {NOTION_TOKEN?:string}).NOTION_TOKEN?.trim()??"";
  if(!token)throw new N1OwnershipHold("notion_unavailable");
  const r=await fetchImpl("https://api.notion.com/v1/pages/"+id,{method:"GET",headers:{authorization:"Bearer "+token,"notion-version":"2025-09-03"},signal:AbortSignal.timeout(8000)}).catch(()=>null);
  if(!r?.ok)throw new N1OwnershipHold("notion_unavailable");
  const doc=await r.json().catch(()=>null) as {id?:string;created_time?:string;parent?:unknown;archived?:boolean;in_trash?:boolean}|null;
  if(!doc||strictPageId(doc.id)!==id||doc.archived||doc.in_trash||!melbourneCreatedDay(doc.created_time))throw new N1OwnershipHold("notion_identity_unverified");
  return {id,business:notionParentBusiness(doc.parent),createdAt:doc.created_time!};
}
/** Owned jobs must not expose another legal entity's customer, property
 * or contacts. Do not "repair" by filtering a wrong contact out silently. */
async function assertOwnedRelations(query:Query,id:string,business:Business){
 const rows=await query<{bad:boolean}>(`SELECT (
  (j.property_id IS NOT NULL AND j.property_id<>'' AND NOT EXISTS(SELECT 1 FROM platform.properties p WHERE p.notion_id=j.property_id AND p.business=j.business))
  OR (j.customer_id IS NOT NULL AND j.customer_id<>'' AND NOT EXISTS(SELECT 1 FROM platform.contacts c WHERE c.notion_id=j.customer_id AND c.business=j.business))
  OR EXISTS(SELECT 1 FROM platform.job_contacts jc LEFT JOIN platform.contacts c ON c.notion_id=jc.contact_id WHERE lower(replace(jc.job_id,'-',''))=lower(replace(j.notion_id,'-','')) AND (c.business IS DISTINCT FROM j.business))
  OR EXISTS(SELECT 1 FROM platform.job_tenants t WHERE lower(replace(t.job_id,'-',''))=lower(replace(j.notion_id,'-','')) AND t.business IS DISTINCT FROM j.business)
  ) AS bad FROM platform.jobs j WHERE j.notion_id=$1 AND j.business=$2`,[id,business]);
 if(rows.length!==1||rows[0]?.bad!==false)throw new N1OwnershipHold("owned_job_relations_unverified");
}
/** Preserve the historical date policy, but distinguish unavailable/ambiguous
 * from verified Notion ownership. A native backup page resolves to its local job. */
export async function resolveN1Owner(input:{jobId:string;business?:Business;query?:Query|null;env?:object;fetchImpl?:FetchLike;mode?:"read"|"write"}):Promise<N1Owner>{
  const id=strictPageId(input.jobId),env=input.env??process.env;
  const db=await n1Query(input.query);
  const {openN2Runtime}=await import("./n2-runtime");
  const registry=await openN2Runtime(db,env);
  const authority=registry?await (await import("./n2-authority")).lookupN2Authority(db,id,input.business):null;
  if(registry&&!authority&&input.mode!=="read"&&(await db("SELECT job_id FROM platform.job_calendar_historical_holds WHERE job_id=$1",[id])).length)throw new N1OwnershipHold("n2_historical_job_requires_review");
  if(authority?.phase==="promoted"){
    const promoted=await db<OwnershipRow>(`SELECT notion_id,business,notion_created_at,native_source,inactive FROM platform.jobs WHERE ${idSql}=$1`,[authority.job_id]);
    if(promoted.length!==1||promoted[0]!.business!==authority.business||promoted[0]!.inactive)throw new N1OwnershipHold("n2_promoted_job_unavailable");
    const row=promoted[0]!;
    await assertOwnedRelations(db,row.notion_id,authority.business);
    return {source:"neon",id:row.notion_id,business:authority.business,createdAt:cmp(row.notion_created_at)};
  }
  if(authority&&input.mode!=="read")throw new N1OwnershipHold("n2_prepared_or_held");
  if(authority&&authority.job_id!==id)throw new N1OwnershipHold("n2_unpromoted_alias");

  const rows=await db<OwnershipRow>(
    `SELECT notion_id,business,notion_created_at,native_source,inactive FROM platform.jobs WHERE ${idSql}=$1`,[id]);
  const aliases=await db<OwnershipRow>(
    `SELECT j.notion_id,j.business,j.notion_created_at,j.native_source,j.inactive FROM platform.jobs j JOIN platform.job_edits e ON lower(replace(e.job_id,'-',''))=lower(replace(j.notion_id,'-','')) WHERE e.action='notion-page-id' AND lower(replace(trim(e.before_text),'-',''))=$1 AND j.native_source='native'`,[id]);
  const native=[...new Map([...rows.filter(r=>r.native_source==="native"),...aliases].map(r=>[r.notion_id,r])).values()];
  if(rows.length>1||native.length>1)throw new N1OwnershipHold("ambiguous_job_identity");
  const row=native[0]??rows[0];
  if(row){
    const b=checkedBrand(row.business);
    if(input.business&&input.business!==b)throw new N1OwnershipHold("cross_business_job");
    if(row.inactive)throw new N1OwnershipHold("inactive_job");
    if(rows.some(r=>r.business!==b))throw new N1OwnershipHold("cross_business_alias");
    const created=cmp(row.notion_created_at);
    if(neonOnlyOn(env)||row.native_source==="native"||(neonPrimaryOn(env)&&ownDatabaseForCreatedAt(created))){
      if(authority)throw new N1OwnershipHold("n2_unpromoted_source_conflict");
      await assertOwnedRelations(db,row.notion_id,b);
      return {source:"neon",id:row.notion_id,business:b,createdAt:created};
    }
    // Even a matching old copy must not be used to attest current brand without
    // verifying its Notion source; a manually transferred page can have moved.
    const notion=await readN1NotionIdentity(id,input.fetchImpl,env);
    if(notion.business!==b)throw new N1OwnershipHold("cross_business_job");
    if(!melbourneCreatedDay(created)||melbourneCreatedDay(created)!==melbourneCreatedDay(notion.createdAt))throw new N1OwnershipHold("creation_time_unverified");
    if(neonPrimaryOn(env)&&ownDatabaseForCreatedAt(notion.createdAt))throw new N1OwnershipHold("neon_job_unavailable");
    return {source:"notion",id,business:b,createdAt:notion.createdAt};
  }
  if(neonOnlyOn(env)||authority)throw new N1OwnershipHold("neon_job_unavailable");
  const notion=await readN1NotionIdentity(id,input.fetchImpl,env);
  if(input.business&&notion.business!==input.business)throw new N1OwnershipHold("cross_business_job");
  if(neonPrimaryOn(env)&&ownDatabaseForCreatedAt(notion.createdAt))throw new N1OwnershipHold("neon_job_unavailable");
  return {source:"notion",id,business:notion.business,createdAt:notion.createdAt};
}
