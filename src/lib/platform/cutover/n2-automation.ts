import "server-only";
import type {Query} from "@/lib/jobs/queries";
import {workflowFenceInstalled,legacyWorkflowHeld} from "@/lib/platform/workflow/legacy-fence";
import {openN2Runtime} from "./n2-runtime";
import {readN2DatabaseIdentity,n2WorkingIdentity,n2LoopbackIdentity,n2FormalSchemaReady} from "./n2-formal-schema";
import {recordN2HoldEvidence,recordN2FormalHoldEvidence,type N2HoldFlow} from "./n2-hold-review";

export type N2HoldObservation={flow:N2HoldFlow;eventIdentity:string;dueAt?:string|null;dryRun?:boolean};
export type N2AutomationGuard=(jobId:string|null|undefined,observation?:N2HoldObservation)=>Promise<boolean>;
/** Legacy queue payloads do not bind recipient, business and source revision.
 * Keep every enrolled/historical job pending until a reviewed revision-specific
 * sender is available. Do not consume, rewrite or auto-replay these entries.
 * This is NOT an external-send lock: N2 transitions still require the actual
 * runtime maintenance fence and drain covering every producer/consumer. */
export async function openN2AutomationGuard(query?:Query|null,env:object=process.env,fixtureHoldCapture=false,scheduledProducer=false):Promise<N2AutomationGuard|null>{
 const effectiveEnv={...process.env,...env};
 const runtime=await openN2Runtime(query,effectiveEnv);
 const workflowQuery=query??runtime;
 const workflowEnv=effectiveEnv as Record<string,string|undefined>;
 const requiresWorkflow=workflowEnv.NODE_ENV==="production"||workflowEnv.PLATFORM_WORKFLOW_RUNTIME_ENABLED==="1"||workflowEnv.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED==="1";
 if(requiresWorkflow&&!workflowQuery)throw Error("Legacy automation authority is unavailable.");
 const workflowFence=requiresWorkflow&&workflowQuery?await workflowFenceInstalled(workflowQuery,workflowEnv):false;
 if(!runtime&&!workflowFence)return null;
 // After the formal registry is separately migrated and a job enrolled,
 // capture cannot be silently toggled off for scheduled producers.
 let formalCapture=false,formalFixture=false;
 if(runtime&&(scheduledProducer||fixtureHoldCapture)){
   const identity=await readN2DatabaseIdentity(runtime);
   if(fixtureHoldCapture){
     if(!n2LoopbackIdentity(identity))throw Error("N2 fixture capture target refused");
     const [probe]=await runtime<{ledger:boolean}>("SELECT to_regclass('platform.schema_migrations') IS NOT NULL ledger");
     if(probe?.ledger){
       const [marker]=await runtime<{n:number}>("SELECT count(*)::int n FROM platform.schema_migrations WHERE migration_id ~ '^[0-9]+_n2_authority_registry[.]sql$'");
       if(!marker||typeof marker.n!=="number")throw Error("N2 fixture ledger unavailable");
       if(marker.n>0){
         if(!await n2FormalSchemaReady(runtime))throw Error("N2 formal fixture schema not verified");
         formalFixture=true;
       }
     }
   }else{
     if(n2WorkingIdentity(identity))formalCapture=true;
     else if(!n2LoopbackIdentity(identity))throw Error("N2 scheduled capture target not verified");
   }
 }
 return async (jobId,observation)=>{
  // A separate operational workflow is not a source-transfer record. Hold
  // its legacy notifications without corrupting the N2 evidence queue.
  if(workflowFence&&(!jobId||await legacyWorkflowHeld(workflowQuery!,jobId)))return true;
  if(!runtime)return false;
  const id=(jobId??"").trim().toLowerCase().replace(/-/g,"");
  if(!/^[0-9a-f]{32}$/.test(id)){
    if((fixtureHoldCapture||formalCapture)&&!observation?.dryRun)throw Error("N2 scheduled hold identity is unbound");
    return true;
  }
  const rows=await runtime<{held:boolean}>(`SELECT (
   EXISTS(SELECT 1 FROM platform.job_source_authority a WHERE a.job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.job_id=a.job_id AND l.alias_id=$1))
   OR EXISTS(SELECT 1 FROM platform.job_calendar_historical_holds h WHERE h.job_id=$1 OR EXISTS(SELECT 1 FROM platform.job_source_alias l WHERE l.job_id=h.job_id AND l.alias_id=$1))
  ) AS held`,[id]);
  if(rows.length!==1||typeof rows[0]?.held!=="boolean")throw Error("N2 automation authority could not be verified");
  // Local rehearsal uses the isolated transaction writer; scheduled real calls
  // require the independently admitted 074 atomic writer. No replay or sending.
  if(rows[0].held&&(fixtureHoldCapture||formalCapture)){
    if(!observation)throw Error("N2 scheduled hold observation is missing");
    if(formalCapture||formalFixture)await recordN2FormalHoldEvidence(runtime,{...observation,sourceJobId:id,mode:formalCapture?"working":"fixture-rehearsal"});
    else await recordN2HoldEvidence(runtime,{...observation,sourceJobId:id});
  }
  return rows[0].held;
 };
}
export function reportN2AutomationHolds(flow:string,count:number){
 if(count)console.warn(JSON.stringify({event:"n2_automation_held",flow,count,pendingPreserved:true}));
 return count?{held:count}:{};
}

/** Normalize existing queue metadata without inventing an event time. */
export function n2ObservationTime(value:string|Date|null|undefined):string|null{
 if(!value)return null;const date=value instanceof Date?value:new Date(value);return Number.isFinite(date.getTime())?date.toISOString():null;
}
