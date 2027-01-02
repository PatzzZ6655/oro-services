import type {Query} from "@/lib/jobs/queries";
import type {JobCoreRecord} from "@/lib/platform/workbench/types";

type Identity = Pick<JobCoreRecord,"business"|"jobId">;
const identity=(row:Identity)=>JSON.stringify([row.business,row.jobId]);

/** A missing row is not evidence that a job was archived: RLS, a partial
 * read, or a broken join can hide it. Only an actual still-readable row
 * satisfying the exact inverse of the platform visibility filter may
 * remove a previous job from the durable workbench snapshot.
 */
export async function assertA12JobCoverage(query:Query,prior:readonly Identity[],next:readonly Identity[],visibleJobPredicate:string):Promise<void>{
 const live=new Set(next.map(identity));
 if(live.size!==next.length||next.some(row=>!row.jobId||!(row.business==="emoro"||row.business==="emporo")))throw Error("Platform job coverage could not be verified.");
 const missing=prior.filter(row=>!live.has(identity(row)));
 if(!missing.length)return;
 const verified=await query<{job_id:string;business:string;excluded:boolean}>(`SELECT j.notion_id AS job_id,j.business,
    (coalesce(j.inactive,false) OR NOT (${visibleJobPredicate})) IS TRUE AS excluded
    FROM platform.jobs j JOIN jsonb_to_recordset($1::jsonb) AS prev(job_id text,business text)
     ON j.notion_id=prev.job_id AND j.business=prev.business`,
    [JSON.stringify(missing.map(row=>({job_id:row.jobId,business:row.business})))]);
 const expected=new Set(missing.map(identity));
 for(const row of verified){
    if(row.excluded!==true||!expected.delete(identity({jobId:row.job_id,business:row.business as Identity["business"]})))throw Error("Platform job coverage could not be verified.");
 }
 if(expected.size!==0)throw Error("Platform job coverage could not be verified.");
}
