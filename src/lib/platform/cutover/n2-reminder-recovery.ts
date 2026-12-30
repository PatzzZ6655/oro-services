import "server-only";
import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";
import {melbourneStart,scheduledStart,visitAlertSql} from "@/lib/job-status/pre-visit";
import {n2PreviewQuery} from "./n2-preview-query";

export type N2VisitRecoveryFact={jobId:string;visitKey:string;business:Business;startAt:string;startStamp:string;alertedStamp:string};
export type N2MaintenanceWindow={start:string;end:string;firstNaturalCycle:string|null};
type RecoveryClass="recorded"|"natural-window-remains"|"manual-review";
const msMinute=60000;
const hash=(rows:unknown)=>createHash("sha256").update(JSON.stringify(rows)).digest("hex");
const instant=(s:string)=>{const t=Date.parse(s);if(!Number.isFinite(t))throw Error("N2 recovery: invalid time");return t};
function canonical(facts:readonly N2VisitRecoveryFact[]){
 const seen=new Set<string>();
 return facts.map(f=>{
   const jobId=f.jobId.toLowerCase().replace(/-/g,"");
   if(!/^[0-9a-f]{32}$/.test(jobId)||!f.visitKey.trim()||!["emoro","emporo"].includes(f.business)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/.test(f.startStamp)||seen.has(f.visitKey))throw Error("N2 recovery: invalid or duplicate visit identity");
   const startAt=new Date(instant(f.startAt)).toISOString();
   const expected=melbourneStart(f.startStamp.slice(0,10),f.startStamp.slice(11));
   if(expected===null||instant(startAt)!==expected)throw Error("N2 recovery: calendar wall-clock conflict");
   seen.add(f.visitKey);
   return {jobId,visitKey:f.visitKey,business:f.business,startAt,startStamp:f.startStamp,alertedStamp:f.alertedStamp};
 }).sort((a,b)=>a.visitKey.localeCompare(b.visitKey));
}
/** Conservative preflight: overlapping appointment windows, original event
 * stamp and potential next natural cycle. Does not trust a reminder DB marker
 * as provider delivery proof and never claims that a future tick will send. */
export function planN2ReminderRecovery(input:{window:N2MaintenanceWindow;facts:readonly N2VisitRecoveryFact[];sourceComplete:boolean}){
 if(!input.sourceComplete)throw Error("N2 recovery: incomplete source");
 const start=instant(input.window.start),end=instant(input.window.end),next=input.window.firstNaturalCycle===null?null:instant(input.window.firstNaturalCycle);
 if(end<=start||end-start>2*60*msMinute||(next!==null&&next<end))throw Error("N2 recovery: window invalid");
 const snapshot=canonical(input.facts);
 const affected=snapshot.flatMap(f=>{
   const visit=instant(f.startAt),opens=visit-75*msMinute,closes=visit-45*msMinute;
   // Include the closed boundary conservatively; a race at pause/resume
   // requires human confirmation rather than treating it as delivered.
   if(closes<start||opens>end)return [];
   const classification:RecoveryClass=f.alertedStamp===f.startStamp?"recorded":
      next!==null&&next>=opens&&next<=closes?"natural-window-remains":"manual-review";
   return [{...f,opensAt:new Date(opens).toISOString(),closesAt:new Date(closes).toISOString(),classification}];
 });
 return {reviewOnly:true as const,sourceDigest:hash(snapshot),window:{start:new Date(start).toISOString(),end:new Date(end).toISOString(),firstNaturalCycle:next===null?null:new Date(next).toISOString()},affected,manualReview:affected.filter(f=>f.classification==="manual-review").length};
}
/** Compare evidence after the fence: an added, changed or removed visit is
 * explicitly reviewed; a recorded marker is not automatically replayed. */
export function compareN2ReminderRecovery(before:ReturnType<typeof planN2ReminderRecovery>,after:ReturnType<typeof planN2ReminderRecovery>){
 if(JSON.stringify(before.window)!==JSON.stringify(after.window))throw Error("N2 recovery: different approved window");
 const old=new Map(before.affected.map(f=>[f.visitKey,f])),recent=new Map(after.affected.map(f=>[f.visitKey,f]));
 const changes:[string,"added"|"changed"|"removed"][]=[];
 for(const [key,f] of recent){const prior=old.get(key);if(!prior)changes.push([key,"added"]);else if(JSON.stringify(prior)!==JSON.stringify(f))changes.push([key,"changed"])}
 for(const key of old.keys())if(!recent.has(key))changes.push([key,"removed"]);
 return {reviewOnly:true as const,changes,manualReview:after.manualReview,sourceChanged:before.sourceDigest!==after.sourceDigest};
}
/** Query exactly the visit scheduler's source projection, but return no names,
 * phone numbers, address, or message content. No cron is triggered. */
export async function readN2MaintenanceVisits(query:Query):Promise<N2VisitRecoveryFact[]>{
 const rows=await n2PreviewQuery(query)<{job_id:string;visit_key:string;business:Business;visit_date:string|null;visit_time:string|null;scheduled_at:string|null;alerted_start:string|null}>(
   `SELECT job_id,visit_key,business,visit_date,visit_time,scheduled_at,alerted_start FROM (${visitAlertSql}) recovery_source`);
 return canonical(rows.map(row=>{
   const wall=row.visit_time?.trim()?{date:(row.visit_date??"").trim(),time:row.visit_time.trim()}:scheduledStart(row.scheduled_at??"");
   if(!wall)throw Error("N2 recovery: source time unavailable");
   const start=melbourneStart(wall.date,wall.time);
   if(start===null)throw Error("N2 recovery: invalid source appointment time");
   return {jobId:row.job_id,visitKey:row.visit_key,business:row.business,startAt:new Date(start).toISOString(),startStamp:`${wall.date}T${wall.time}`,alertedStamp:row.alerted_start??""};
 }));
}
