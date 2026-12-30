import type {Business} from "@/lib/jobs-app/types";
import type {JobCoreRecord} from "@/lib/platform/workbench/types";
import type {A12State} from "./store";
import type {Query} from "@/lib/jobs/queries";
import {canonicalJson,sha256Hex} from "@/lib/platform/quotes/online/hash";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {isUrgentJob} from "@/lib/platform/workbench/job-facade";
import {jobIsClosed} from "@/lib/platform/workbench/intelligence/rules";
export type ParityKind="active_jobs"|"contacting_tenant"|"new_work_order"|"today_route"|"critical_alert";
export type ParityRow={kind:ParityKind;business:Business;jobId:string;status:string;scheduledAt?:string;eventId?:string};
export type ParityObservation={observedAt:string;sampleDay:string;source:"actual_slack"|"synthetic";sourceComplete:boolean;workbenchFresh:boolean;criticalReachable:boolean;rollbackVerified:boolean;
 /** IDs/digests of independently read Slack messages/checks, not a cron state file. */
 receipts:Record<ParityKind,string[]>;slack:ParityRow[];workbench:ParityRow[]};
export type ParityResult={observation:Omit<ParityObservation,"slack"|"workbench">;missing:string[];extra:string[];duplicates:string[];mismatched:string[];pass:boolean;retirementEligible:false;evidenceHash:string};
const kinds:ParityKind[]=["active_jobs","contacting_tenant","new_work_order","today_route","critical_alert"];
const activeGroups=["New Work Order","Quote (Approved)","Job Key Appointing","Time Confirming","Awaiting Approval","Return Visit"];
const activePrefixes=["Quoting","In Progress","Variation","Contacting"];
const dateMel=(s:string)=>new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(s));
const normalize=(s:string)=>s.replace(/-/g,"").trim().toLowerCase();
function key(row:ParityRow){return [row.kind,row.business,normalize(row.jobId),row.kind==="today_route"?(row.eventId??""):""].join(":")}
function fact(row:ParityRow){return {status:row.status.trim(),scheduledAt:row.scheduledAt&&Number.isFinite(Date.parse(row.scheduledAt))?new Date(row.scheduledAt).toISOString():""}}
/** Workbench assertion list. Slack observation must come from independently
 * captured actual posted content, not this same derivation or OpenClaw state. */
export function workbenchParityRows(state:A12State,now:string):ParityRow[]{
 const today=dateMel(now),rows:ParityRow[]=[];
 for(const job of state.jobs){
  const status=job.status.trim();if(jobIsClosed(job))continue;
  const row=(kind:ParityKind,extra:Partial<ParityRow>={})=>({kind,business:job.business,jobId:job.jobId,status,...extra});
  if(activeGroups.includes(status)||activePrefixes.some(p=>status.startsWith(p)))rows.push(row("active_jobs"));
  if(status.startsWith("Contacting"))rows.push(row("contacting_tenant"));
  if(status==="New Work Order")rows.push(row("new_work_order"));
  if(isUrgentJob(job))rows.push(row("critical_alert"));
  const linked=state.calendar.filter(e=>e.business===job.business&&e.state==="confirmed"&&e.eventId===job.calendarEventId&&e.start&&dateMel(e.start)===today);
  if(linked.length)for(const v of linked)rows.push(row("today_route",{eventId:v.eventId,scheduledAt:v.start}));
  else if(job.scheduled&&Number.isFinite(Date.parse(job.scheduled))&&dateMel(job.scheduled)===today)rows.push(row("today_route",{eventId:job.calendarEventId??"",scheduledAt:job.scheduled}));
 }
 return rows;
}
export function compareParity(obs:ParityObservation):ParityResult{
 const missing:string[]=[],extra:string[]=[],duplicates:string[]=[],mismatched:string[]=[];
 function index(rows:ParityRow[],side:string){const map=new Map<string,ParityRow>();for(const row of rows){if(!kinds.includes(row.kind)||!["emoro","emporo"].includes(row.business)||!row.jobId)throw Error("Invalid parity identity");const k=key(row);if(map.has(k))duplicates.push(side+":"+k);else map.set(k,row)}return map}
 const l=index(obs.slack,"slack"),r=index(obs.workbench,"workbench");
 for(const [k,v] of l){if(!r.has(k))missing.push(k);else if(canonicalJson(fact(v))!==canonicalJson(fact(r.get(k)!)))mismatched.push(k)}
 for(const k of r.keys())if(!l.has(k))extra.push(k);
 const receiptComplete=kinds.every(k=>Array.isArray(obs.receipts[k])&&obs.receipts[k].length>0&&obs.receipts[k].every(x=>typeof x==="string"&&x.length>0));
 const validDate=Number.isFinite(Date.parse(obs.observedAt))&&dateMel(obs.observedAt)===obs.sampleDay;
 const pass=validDate&&obs.sourceComplete&&obs.workbenchFresh&&obs.criticalReachable&&obs.rollbackVerified&&receiptComplete&&missing.length===0&&extra.length===0&&duplicates.length===0&&mismatched.length===0;
 const {slack,workbench,...observation}=obs;
 return {observation,missing,extra,duplicates,mismatched,pass,retirementEligible:false,evidenceHash:sha256Hex(canonicalJson(obs))};
}
/** Even a complete synthetic rehearsal cannot count toward actual two-week parity.
 * All 14 consecutive Melbourne days must have actual complete observations and no
 * mismatch; this produces only a review eligibility result, never stops Slack. */
export function retirementReview(results:readonly ParityResult[],endDay:string){
 const end=new Date(endDay+"T12:00:00Z");if(!Number.isFinite(end.getTime()))return {eligible:false,missingDays:["Invalid date"],failedDays:[]};
 const missingDays:string[]=[],failedDays:string[]=[];
 for(let n=13;n>=0;n--){const day=new Date(end.getTime()-n*86400000).toISOString().slice(0,10);const rows=results.filter(x=>x.observation.source==="actual_slack"&&x.observation.sampleDay===day);
  if(!rows.length)missingDays.push(day);else if(rows.some(r=>!r.pass))failedDays.push(day);
 }
 return {eligible:missingDays.length===0&&failedDays.length===0,missingDays,failedDays};
}
/** Internal evidence intake for future separately authorized monitoring only.
 * Not connected to a cron, Slack write or retirement action. */
export async function recordParity(query:Query,result:ParityResult,org="oro"){
 return runQueryTransaction(query,async tx=>{
  const [state]=await tx<{org_id:string}>("SELECT org_id FROM platform.workbench_a12_state WHERE org_id=$1 FOR SHARE",[org]);if(!state)throw Error("No durable workbench state");
  const rows=await tx("INSERT INTO platform.workbench_slack_parity(org_id,checked_at,sample_day,evidence_hash,result_json) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(org_id,evidence_hash) DO NOTHING RETURNING evidence_hash",[org,result.observation.observedAt,result.observation.sampleDay,result.evidenceHash,JSON.stringify(result)]);
  return rows.length===1;
 });
}
