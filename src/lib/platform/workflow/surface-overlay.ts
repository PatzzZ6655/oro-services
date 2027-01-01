import "server-only";
import {openBillingQuery} from "@/lib/platform/billing/quote-store";
import type {Query} from "@/lib/jobs/queries";
import {isBusiness,type Business} from "@/lib/jobs-app/types";
import {workflowFenceInstalled} from "./legacy-fence";
import {workflowDisplayRuntime} from "./runtime";
import type {OperationalDisplay} from "./display";

export const workflowSurfaceKey=(business:string,jobId:string)=>business+":"+jobId.replace(/-/g,"").toLowerCase();
export type WorkflowOverlay=ReadonlyMap<string,OperationalDisplay|null>;
/** Read admitted identities from the same platform registry used by existing
 * routes. An unauthorized/held identity is never returned as a legacy job.
 * Current pilot is ORO-only. No extra evidence stores or automatic writes. */
export async function loadWorkflowOverlay(email:string,query?:Query,business?:Business):Promise<WorkflowOverlay>{
 const required=process.env.NODE_ENV==="production"||process.env.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED==="1"||process.env.PLATFORM_WORKFLOW_RUNTIME_ENABLED==="1";
 if(!required&&!query)return new Map();
 const opened=query?null:await openBillingQuery();
 const q=query??opened?.query;
 if(!q)throw Error("Workflow status source is unavailable.");
 if(!await workflowFenceInstalled(q))return new Map();
 const rows=await q<{notion_id:string;business:string;wf_org:string;wf_phase:string}>(`SELECT notion_id,business,wf_org,wf_phase FROM platform.jobs
 WHERE wf_phase<>'legacy' AND ($1='' OR business=$1) ORDER BY business,notion_id`,[business??""]);
 const out=new Map<string,OperationalDisplay|null>();
 for(const r of rows){
  if(!isBusiness(r.business)||!r.notion_id)throw Error("Workflow identity is unverified.");
  const key=workflowSurfaceKey(r.business,r.notion_id);
  if(out.has(key))throw Error("Workflow identity is ambiguous.");
  if(!email||r.wf_org!=="oro"||r.wf_phase!=="active"){out.set(key,null);continue;}
  out.set(key,await workflowDisplayRuntime({email,business:r.business,jobId:r.notion_id}).catch(()=>null));
 }
 return out;
}
export function applyWorkflowOverlay<T extends {jobId:string;business:string}>(rows:readonly T[],overlay:WorkflowOverlay):(T&{operationalWorkflow?:OperationalDisplay})[]{
 return rows.flatMap(row=>{
  const k=workflowSurfaceKey(row.business,row.jobId);
  if(!overlay.has(k)){const clean={...row} as T&{operationalWorkflow?:OperationalDisplay};delete clean.operationalWorkflow;return [clean];}
  const display=overlay.get(k);
  return display?[{...row,operationalWorkflow:display}]:[];
 });
}

/** Exact provider identifiers only. Legacy Google events from a held workflow
 * must not reappear as independent editable calendar cards. */
export async function protectedWorkflowEvents(query:Query,overlay:WorkflowOverlay):Promise<Set<string>>{
 if(!overlay.size)return new Set();
 const rows=await query<{event_id:string}>(`SELECT DISTINCT event_id FROM (
 SELECT unnest(ARRAY[j.google_calendar_event_id,j.key_collect_event_id,j.key_return_event_id,j.waiting_event_id]) event_id
 FROM platform.jobs j WHERE j.wf_phase<>'legacy'
 UNION ALL SELECT v.event_id FROM platform.job_visits v JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(v.job_id,'-',''))
 WHERE j.wf_phase<>'legacy') x WHERE nullif(trim(event_id),'') IS NOT NULL`);
 return new Set(rows.map(x=>x.event_id));
}
