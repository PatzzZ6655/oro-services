import "server-only";
import type {Query} from "@/lib/jobs/queries";
import {createNeonQuery} from "@/lib/platform/neon-query";
import {databaseConnectionString} from "@/lib/jobs/connection";
import {n2WorkingIdentity,readN2DatabaseIdentity,N2_WORKING_TARGET} from "@/lib/platform/cutover/n2-formal-schema";
import {createWorkflowSchedulePost} from "./schedule-http";
import {createRelationalWorkflowStore} from "./relational-store";
import {attestWorkflowPrincipal,attestWorkflowActor,resolveWorkflowActor} from "./runtime-principal";
import {readWorkflowDisplay} from "./runtime-read";
import type {Business} from "@/lib/jobs-app/types";
import {jobsJson} from "@/lib/jobs-app/guard";

const writerRole="oro_workflow_writer";
const validHosts=new Set([N2_WORKING_TARGET.endpoint+".ap-southeast-2.aws.neon.tech",N2_WORKING_TARGET.endpoint+"-pooler.ap-southeast-2.aws.neon.tech"]);
/** No credential fallback to PLATFORM_DATABASE_URL, A11 or DATABASE_URL.
 * Pilot is scoped to the existing ORO organization; SaaS account selection
 * will need independently authenticated organization membership. */
export function workflowWriterUrl(env:Record<string,string|undefined>=process.env):string|null{
 if(env.PLATFORM_WORKFLOW_RUNTIME_ENABLED!=="1"||env.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED!=="1")return null;
 let u:URL;
 try{u=new URL(env.WORKFLOW_DATABASE_URL??"")}catch{return null}
 if(!["postgres:","postgresql:"].includes(u.protocol)||!validHosts.has(u.hostname)||u.pathname!=="/"+N2_WORKING_TARGET.db||u.port&&u.port!=="5432"||u.username!==writerRole||!u.password)return null;
 for(const k of u.searchParams.keys())if(!["sslmode","channel_binding"].includes(k))return null;
 const ssl=u.searchParams.getAll("sslmode"),cb=u.searchParams.getAll("channel_binding");
 if(ssl.length!==1||ssl[0]!=="verify-full"||cb.length>1||cb.length===1&&!["require","prefer"].includes(cb[0]!))return null;
 return databaseConnectionString(u.href);
}
async function attestRuntime(tx:Query){
 if(!n2WorkingIdentity(await readN2DatabaseIdentity(tx)))throw Error("Workflow database identity unavailable.");
 await attestWorkflowPrincipal(tx,writerRole);
}
/** Read-only authenticated runtime service. Admitted records must never
 * silently fall back to a legacy status on an unavailable result. */
export async function workflowDisplayRuntime(input:{email:string;business:Business;jobId:string},env:Record<string,string|undefined>=process.env){
 const url=workflowWriterUrl(env);
 if(!url)return null;
 return readWorkflowDisplay(createNeonQuery(url),attestRuntime,{...input,orgId:"oro"});
}
/** Production HTTP service remains default-off until legacy dispatch,
 * read projections, DB admission and role grants are proven.
 * The relational adapter is the same code used by the real-PG integration test.
 */
export function workflowScheduleRuntime(env:Record<string,string|undefined>=process.env){
 return async (request:Request):Promise<Response>=>{
  const url=workflowWriterUrl(env);
  if(!url)return jobsJson({ok:false,message:"Workflow scheduling is not enabled."},503);
  const query=createNeonQuery(url);
  const attest=attestRuntime;
  return createWorkflowSchedulePost({
   resolveActor:async(email,business,jobId)=>{
    await attest(query);
    return resolveWorkflowActor(query,email,business,jobId,"oro");
   },
   storeForActor:actor=>createRelationalWorkflowStore(query,attest,writerRole,(tx,scope)=>attestWorkflowActor(tx,actor,scope)),
  })(request);
 };
}
