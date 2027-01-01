import "server-only";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {assertN2CalendarJob} from "@/lib/platform/cutover/n2-runtime";
import type {Business} from "@/lib/jobs-app/types";
import {resolveWorkflowActor} from "./runtime-principal";
import {loadScopedWorkCase} from "./relational-store";
import {workflowDisplay,heldWorkflowDisplay,type OperationalDisplay} from "./display";

/** Real read adapter: same scoped relational rows as writer, one repeatable
 * read snapshot, no row locks, no edits or provider effects. Null means
 * no authorized record, never a legacy fallback for an admitted job. */
export async function readWorkflowDisplay(query:Query,attest:(tx:Query)=>Promise<void>,input:{email:string;orgId:string;business:Business;jobId:string}):Promise<OperationalDisplay|null>{
 return runQueryTransaction(query,async tx=>{
  await tx("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await attest(tx);
  const actor=await resolveWorkflowActor(tx,input.email,input.business,input.jobId,input.orgId);
  if(!actor)return null;
  try{
   await assertN2CalendarJob(tx,{jobId:actor.scope.jobId,business:input.business});
   const {row,facts}=await loadScopedWorkCase(tx,actor.scope);
   if(row.wf_phase!=="active")return heldWorkflowDisplay();
   return workflowDisplay(facts,actor.scope,row.wf_authority_revision);
  }catch{return heldWorkflowDisplay();}
 });
}
