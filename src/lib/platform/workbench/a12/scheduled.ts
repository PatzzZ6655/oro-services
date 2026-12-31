import {timingSafeEqual} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import {neonOnlyOn,notionExitGuardOn} from "@/lib/platform/cutover/flags";
import {a12Enabled} from "./schema";
import {openA12Query} from "./runtime";
import {runA12Sync} from "./sync";
import {A12Conflict} from "./store";

export const A12_SCHEDULED_FLAG = "PLATFORM_WORKBENCH_SCHEDULED_SYNC_ENABLED";
const minGapMs = 10 * 60000;
type Env = Record<string,string|undefined>;
type CursorRow = {source:string;business:string;status:string;last_success_at:string|Date|null;unrouted:string|null};
type Result = Pick<Awaited<ReturnType<typeof runA12Sync>>,"ok"|"dryRun"|"liveSend"|"writesDatabase"|"writesExternal"|"dataStale"|"sourceMode"|"counts"|"sources">;
type Dependencies = {
  open:(env:Env)=>Promise<Query>;
  sync:(query:Query,now:string)=>Promise<Result>;
  clock:()=>Date;
};
const defaults:Dependencies = {
  open:openA12Query,
  sync:(query,now)=>runA12Sync({query,now,business:"all"}),
  clock:()=>new Date(),
};
function json(body:unknown,status=200){return Response.json(body,{status,headers:{"cache-control":"no-store, private"}})}
function authorized(request:Request,env:Env):boolean{
  const secret=env.CRON_SECRET?.trim()??"";
  if(secret.length<16)return false;
  const expected=Buffer.from("Bearer "+secret);
  const received=Buffer.from(request.headers.get("authorization")??"");
  return expected.length===received.length&&timingSafeEqual(expected,received);
}

/** Cursor freshness, NOT the state edit time: a human review does not refresh
 * Gmail or Calendar. Only a complete recent healthy sync may be skipped. */
export function allRecentlyHealthy(rows:readonly CursorRow[],now:Date):boolean{
  if(rows.length!==6)return false;
  const expected=new Set(["platform:emoro","platform:emporo","gmail:emoro","gmail:emporo","calendar:emoro","calendar:emporo"]);
  for(const row of rows){
    if(!expected.delete(row.source+":"+row.business)||row.status!=="healthy"||row.unrouted!=="0"||!row.last_success_at)return false;
    const stamp=new Date(row.last_success_at).getTime(),age=now.getTime()-stamp;
    if(!Number.isFinite(age)||age<0||age>=minGapMs)return false;
  }
  return expected.size===0;
}

/** An independent evidence-only task for the existing server scheduler.
 * No customer messages, status writes, official job/payment/calendar changes,
 * or provider cursor/body/token disclosure in a cron response. Default OFF. */
export async function handleScheduledWorkbenchSync(request:Request,env:Env=process.env,deps:Dependencies=defaults):Promise<Response>{
  if(!authorized(request,env))return json({ok:false,message:"That cron secret was not accepted."},401);
  if(env[A12_SCHEDULED_FLAG]!=="1")return json({ok:false,message:"Scheduled workbench refresh is disabled."},404);
  if(!a12Enabled(env)||!neonOnlyOn(env)||!notionExitGuardOn(env))return json({ok:false,message:"Authoritative workbench storage is not ready."},503);
  try{
    const at=deps.clock();
    const query=await deps.open(env);
    const cursors=await query<CursorRow>("SELECT c.source,c.business,c.status,c.last_success_at,s.health_json->>'unrouted' AS unrouted FROM platform.workbench_sync_cursors c JOIN platform.workbench_a12_state s ON s.org_id=c.org_id WHERE c.org_id=$1",["oro"]);
    if(allRecentlyHealthy(cursors,at))return json({ok:true,skipped:true,reason:"recent_complete_refresh",writesDatabase:false,writesExternal:false,liveSend:false});
    const result=await deps.sync(query,at.toISOString());
    if(result.ok!==true||result.dryRun!==true||result.liveSend!==false||result.writesExternal!==false||result.writesDatabase!==true){
      return json({ok:false,message:"Workbench evidence response could not be verified."},503);
    }
    const counts={matched:result.counts.matched,ambiguous:result.counts.ambiguous,unmatched:result.counts.unmatched,conflict:result.counts.conflict};
    const sources=result.sources.map(source=>({source:source.source,status:source.status,dataStale:source.dataStale}));
    return json({ok:!result.dataStale,skipped:false,dataStale:result.dataStale,sourceMode:result.sourceMode,counts,sources,writesDatabase:result.writesDatabase,writesExternal:false,liveSend:false},result.dataStale?503:200);
  }catch(error){
    // Existing revision CAS rejects concurrent changes without retrying. The
    // scheduler may try at its next normal tick; the losing call never writes.
    if(error instanceof A12Conflict)return json({ok:false,message:"Workbench changed during refresh; next scheduled check can retry.",writesDatabase:false,writesExternal:false,liveSend:false},409);
    return json({ok:false,message:"Workbench storage or source refresh unavailable. Check the existing snapshot.",writesExternal:false,liveSend:false},503);
  }
}
