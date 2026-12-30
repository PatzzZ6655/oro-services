import { connection } from "next/server";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { createNeonQuery } from "@/lib/platform/neon-query";
import { platformDatabaseDecision,testBranchId } from "@/lib/platform/automations/types";
import { neonOnlyOn,notionExitGuardOn,independentCalendarOn } from "@/lib/platform/cutover/flags";
import { calendarReconcileHealth } from "@/lib/platform/calendar/reconcile-health";
import { reconcileRealCalendars } from "@/lib/platform/calendar/reconcile";
import { melbourneHour,syncAllowed } from "@/lib/platform/parallel/report";

export const maxDuration=30;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
/** Explicit future schedule; no crontab or Vercel cron is installed by N1.
 * Only admitted after all legacy jobs are verified and Neon-only is approved. */
export async function POST(request:Request){
 await connection();
 const secret=process.env.CRON_SECRET?.trim()??"";
 if(secret.length<16||request.headers.get("authorization")!==`Bearer ${secret}`)return json({ok:false,message:"Unauthorised."},401);
 if(!neonOnlyOn()||!notionExitGuardOn()||!independentCalendarOn())return json({ok:false,message:"Independent Calendar is not admitted."},403);
 let dryRun=false;
 try{
  const b=await request.text();
  if(b.trim()){const p=JSON.parse(b);if(!p||typeof p!=="object"||Array.isArray(p))throw Error();dryRun=p.dryRun===true||p.dry_run===true}
 }catch{return json({ok:false,message:"Invalid request."},400)}
 if(!syncAllowed(dryRun,melbourneHour()))return json({ok:true,skipped:true,wrote:false});
 const url=process.env.PLATFORM_DATABASE_URL?.trim()??"";
 if(platformDatabaseDecision(url)!=="check")return json({ok:false,message:"Database unavailable."},503);
 try{
  const query=createNeonQuery(databaseConnectionString(url));
  const [row]=await query<{branch:string|null}>("SELECT current_setting('neon.branch_id',true) AS branch");
  if(row?.branch!==testBranchId)return json({ok:false,message:"Wrong working database target."},503);
  const result=await reconcileRealCalendars({dryRun,branch:testBranchId,query,env:process.env,fetchImpl:fetch});
  const calendarHealth=calendarReconcileHealth(result);
  if(!calendarHealth.ok)return json({ok:false,calendarHealth},503);
  return json({ok:true,...result,calendarHealth});
 }catch{return json({ok:false,message:"Calendar reconcile failed; no retry is authorised."},503)}
}
