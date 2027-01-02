import "server-only";
import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";

export type LegacyWorkflowScope={jobId:string;business?:Business};
type Env=Record<string,string|undefined>;
const key=(s:string)=>s.trim().toLowerCase().replace(/-/g,"");
/** Durable schema discovery. A partially installed authority schema or a
 * failed probe cannot downgrade to legacy. No data changes or DDL. */
export async function workflowFenceInstalled(query:Query,env:Env=process.env):Promise<boolean>{
 // Catalog identity is visible to a scoped reader without granting USAGE on workflow_rel.
 const rows=await query<{columns:number;receipt:boolean}>(`SELECT
 count(*)::int AS columns,
 (SELECT CASE WHEN count(*)=0 THEN false WHEN count(*)=1 AND bool_and(c.relkind='r') THEN true ELSE NULL::boolean END
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='workflow_rel' AND c.relname='receipt') AS receipt
 FROM pg_attribute WHERE attrelid=to_regclass('platform.jobs') AND NOT attisdropped
 AND attnum>0 AND attname IN('wf_org','wf_phase','wf_authority_revision','wf_case_revision')`);
 const r=rows[0];
 if(rows.length!==1||!r||typeof r.columns!=="number"||typeof r.receipt!=="boolean")throw Error("Workflow authority schema is unverified.");
 if(r.columns===4&&r.receipt)return true;
 if(r.columns===0&&!r.receipt&&env.PLATFORM_WORKFLOW_RUNTIME_ENABLED!=="1"&&env.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED!=="1")return false;
 throw Error("Workflow authority schema is missing or partial.");
}
/** Must be called using the legacy DB identity that can see all old jobs
 * across both ORO entities. Exact scoped job/alias, never address matching.
 * Unbound/missing records are not authorised for provider dispatch. */
export async function legacyWorkflowHeld(query:Query,jobId:string,business?:Business):Promise<boolean>{
 const id=key(jobId);
 const canonical=/^[a-f0-9]{32}$/.test(id);
 if(!jobId.trim()||jobId.length>200)return true;
 const rows=await query<{business:string;phase:string}>(`SELECT j.business,j.wf_phase phase
 FROM platform.jobs j WHERE ($2::boolean AND (lower(replace(j.notion_id,'-',''))=$1
 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.alias_id=$1 AND l.job_id=lower(replace(j.notion_id,'-','')))))
 OR (NOT $2::boolean AND j.notion_id=$3)`,[id,canonical,jobId.trim()]);
 if(rows.length!==1||!rows[0]||business&&rows[0].business!==business)return true;
 return rows[0].phase!=="legacy";
}
export async function assertLegacyWorkflowJob(query:Query,scope:LegacyWorkflowScope,env:Env=process.env):Promise<void>{
 if(await workflowFenceInstalled(query,env)&&await legacyWorkflowHeld(query,scope.jobId,scope.business))throw Error("Visit belongs to a protected or unverified workflow.");
}
/** Check exact event ownership even when address/time claim selects an event
 * after the first preflight. Protect all existing operational calendar pointers. */
export async function assertLegacyWorkflowEvent(query:Query,eventId:string):Promise<void>{
 if(!eventId.trim())return;
 const rows=await query<{held:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.jobs j WHERE j.wf_phase<>'legacy' AND
 ($1 IN(j.google_calendar_event_id,j.key_collect_event_id,j.key_return_event_id,j.waiting_event_id)
 OR EXISTS(SELECT 1 FROM platform.job_visits v WHERE v.event_id=$1 AND (lower(replace(v.job_id,'-',''))=lower(replace(j.notion_id,'-','')) OR EXISTS(SELECT 1 FROM platform.job_source_alias a WHERE a.alias_id=lower(replace(v.job_id,'-','')) AND a.job_id=lower(replace(j.notion_id,'-',''))))))) AS held`,[eventId]);
 if(rows.length!==1||rows[0]?.held!==false)throw Error("Calendar event ownership is protected or unverified.");
}
