import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { DeskDoc } from "@/lib/jobs-app/desk-list";
import {chooseDeskJobs} from "./source";
import {resolveN1Owner,strictPageId} from "./n1-ownership";
import type {AuthorityPhase} from "./n2-authority";
export type Registry={job_id:string;business:Business;phase:AuthorityPhase;aliases:string[]};
const fail=(reason:string):never=>{throw Error("N2 desk source hold: "+reason)};
export async function loadN2DeskRegistry(query:Query,business:Business):Promise<Registry[]>{
 return query<Registry>(`SELECT a.job_id,a.business,a.phase,COALESCE((SELECT array_agg(l.alias_id ORDER BY l.alias_id) FROM platform.job_source_alias l WHERE l.job_id=a.job_id),ARRAY[]::text[]) aliases FROM platform.job_source_authority a ORDER BY a.job_id`);
}
export function mergeN2DeskJobs(input:{business:Business;registry:Registry[];notion:SmsOpenJob[];neon:SmsOpenJob[];env?:object}){
 const keys=new Map<string,Registry>(),promoted=new Set<string>();
 for(const row of input.registry){
  if((row.business!=="emoro"&&row.business!=="emporo")||!["promoted","prepared","hold"].includes(row.phase))fail("registry_brand_or_phase");
  for(const key of [row.job_id,...row.aliases].map(strictPageId)){if(keys.has(key))fail("ambiguous_registry");keys.set(key,row)}
  if(row.phase==="promoted"&&row.business===input.business)promoted.add(strictPageId(row.job_id));
 }
 const inspect=(rows:SmsOpenJob[])=>{const seen=new Set<string>();for(const row of rows){const id=strictPageId(row.jobId);if(row.business!==input.business||seen.has(id)|| (keys.has(id)&&keys.get(id)!.business!==input.business))fail("duplicate_or_cross_brand");seen.add(id)}};
 inspect(input.notion);inspect(input.neon);
 const legacy=chooseDeskJobs(input.notion.filter(r=>!keys.has(strictPageId(r.jobId))),input.neon.filter(r=>!keys.has(strictPageId(r.jobId))),input.env);
 const output=[...legacy];
 for(const record of input.registry.filter(r=>r.business===input.business)){
  const id=strictPageId(record.job_id);
  const sources=record.phase==="promoted"?input.neon:input.notion;
  const matches=sources.filter(r=>strictPageId(r.jobId)===id);
  if(matches.length!==1)fail("registered_job_missing");
  output.push(matches[0]!);
 }
 inspect(output);
 return {jobs:output,promoted,aliases:keys};
}
/** Promoted documents are selected as full rows. No stale Notion PDF URI or
 * cached amount may be pasted onto the Neon row. */
export function mergeN2DeskDocuments(input:{legacy:DeskDoc[];neon:DeskDoc[];promoted:Set<string>;aliases:Map<string,Registry>}){
 const reg=(id:string)=>input.aliases.get(strictPageId(id));
 const old=input.legacy.filter(d=>reg(d.jobId)?.phase!=="promoted");
 const fresh=input.neon.filter(d=>input.promoted.has(strictPageId(d.jobId)));
 const seen=new Set<string>();for(const d of fresh){const key=strictPageId(d.jobId)+":"+d.number.trim().toLowerCase();if(seen.has(key))fail("duplicate_promoted_document");seen.add(key)}
 return [...old,...fresh];
}
export async function validateN2DeskPromoted(query:Query,records:Registry[],business:Business,env:object=process.env){
 for(const reg of records.filter(r=>r.phase==="promoted"&&r.business===business)){
  const owner=await resolveN1Owner({jobId:reg.job_id,business,query,mode:"read",env});
  if(owner.source!=="neon"||strictPageId(owner.id)!==reg.job_id)fail("promoted_owner_unverified");
  const ids=[reg.job_id,...reg.aliases].map(strictPageId);
  const checked=await query<{bad:boolean}>(`SELECT (
   EXISTS(SELECT 1 FROM platform.quotes q LEFT JOIN platform.properties p ON p.notion_id=q.property_id LEFT JOIN platform.contacts c ON c.notion_id=q.customer_id WHERE lower(replace(q.job_id,'-',''))=ANY($3::text[]) AND (lower(replace(q.job_id,'-',''))<>$1 OR q.business IS DISTINCT FROM $2 OR (q.property_id IS NOT NULL AND p.business IS DISTINCT FROM $2) OR (q.customer_id IS NOT NULL AND c.business IS DISTINCT FROM $2)))
   OR EXISTS(SELECT 1 FROM platform.invoices i LEFT JOIN platform.properties p ON p.notion_id=i.property_id LEFT JOIN platform.contacts c ON c.notion_id=i.customer_id WHERE lower(replace(i.job_id,'-',''))=ANY($3::text[]) AND (lower(replace(i.job_id,'-',''))<>$1 OR i.business IS DISTINCT FROM $2 OR (i.property_id IS NOT NULL AND p.business IS DISTINCT FROM $2) OR (i.customer_id IS NOT NULL AND c.business IS DISTINCT FROM $2)))
   OR EXISTS(SELECT 1 FROM platform.documents d JOIN platform.quotes q ON d.parent_kind='quote' AND lower(replace(d.parent_id,'-',''))=lower(replace(q.notion_id,'-','')) WHERE lower(replace(q.job_id,'-',''))=ANY($3::text[]) AND d.business IS DISTINCT FROM $2)
   OR EXISTS(SELECT 1 FROM platform.documents d JOIN platform.invoices i ON d.parent_kind='invoice' AND lower(replace(d.parent_id,'-',''))=lower(replace(i.notion_id,'-','')) WHERE lower(replace(i.job_id,'-',''))=ANY($3::text[]) AND d.business IS DISTINCT FROM $2)
  ) bad`,[reg.job_id,business,ids]);
  if(checked.length!==1||checked[0]?.bad!==false)fail("promoted_child_brand_conflict");
 }
}

/** Remove only the explicitly promoted identities from legacy enrichment.
 * Billing-native rows with a missing or conflicting canonical counterpart
 * are a hold, not silent disappearance or cross-source field merging. */
export function splitN2FinancialRows<T extends {business:Business;jobId:string;number:string;amountInc:string;docId:string;pdfUrl?:string}>(input:{registry:Registry[];notion:T[];neon:T[];billing:readonly {business:Business;jobId:string;number:string;amountInc:string;docId:string;pdfUrl?:string}[]}){
 const identities=new Map<string,Registry>();
 for(const r of input.registry)for(const id of [r.job_id,...r.aliases].map(strictPageId)){if(identities.has(id))fail("ambiguous_registry");identities.set(id,r)}
 const rec=(row:{jobId:string;business:Business})=>{if(!row.jobId)return undefined;let key:string;try{key=strictPageId(row.jobId)}catch{return undefined};const record=identities.get(key);if(record&&record.business!==row.business)fail("financial_cross_brand");return record};
 const promoted=(row:{jobId:string;business:Business})=>rec(row)?.phase==="promoted";
 const canonical=input.neon.filter(promoted);
 const key=(r:{business:Business;jobId:string;number:string})=>r.business+":"+strictPageId(r.jobId)+":"+r.number.trim().toLowerCase();
 const byKey=new Map<string,T>();for(const r of canonical){if(byKey.has(key(r)))fail("duplicate_promoted_document");byKey.set(key(r),r)}
 for(const row of input.billing.filter(promoted)){const match=byKey.get(key(row));if(!match||String(match.amountInc)!==String(row.amountInc)||match.docId!==row.docId||String(match.pdfUrl??"")!==String(row.pdfUrl??""))fail("promoted_billing_requires_reconciliation")}
 return {canonical,ordinaryNotion:input.notion.filter(r=>!promoted(r)),ordinaryNeon:input.neon.filter(r=>!promoted(r)),ordinaryBilling:input.billing.filter(r=>!promoted(r))};
}
