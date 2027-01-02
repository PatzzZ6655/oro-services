import {isA12ScopedTransaction} from "./runtime-scoped-tx";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {canonicalJson,sha256Hex} from "@/lib/platform/quotes/online/hash";
import type {Business} from "@/lib/jobs-app/types";
import type {JobCoreRecord,WorkbenchActivityEvent,WorkbenchEvidenceEvent,WorkbenchMatchChoice,WorkbenchReviewItem,WorkbenchSyncCursor} from "@/lib/platform/workbench/types";
import type {SourceHealthChip} from "@/lib/platform/workbench/connectors/types";
import type {A12GmailMessage} from "./gmail";
import type {StoredCalendarEvent} from "./calendar";
import {isActiveJob} from "../job-facade";
import {matchChoiceCandidatesHash,matchChoiceSourceHash,matchChoiceSourcesFresh,resolvedEvidenceMatch,reconcileWorkbenchEvidence} from "@/lib/platform/workbench/reconcile";

export type A12State={
 revision:number;updatedAt:string;jobs:JobCoreRecord[];activity:Omit<WorkbenchActivityEvent,"occurredLabel">[];
 cursors:WorkbenchSyncCursor[];evidence:WorkbenchEvidenceEvent[];calendar:StoredCalendarEvent[];reviews:WorkbenchReviewItem[];matchChoices:WorkbenchMatchChoice[];
 sources:SourceHealthChip[];unrouted:number;unroutedMessages:A12GmailMessage[];acknowledgedUnrouted:{id:string;at:string}[];
};
export const emptyA12State=():A12State=>({revision:0,updatedAt:"",jobs:[],activity:[],cursors:[],evidence:[],calendar:[],reviews:[],matchChoices:[],sources:[],unrouted:0,unroutedMessages:[],acknowledgedUnrouted:[]});
export class A12Conflict extends Error{constructor(){super("Workbench changed during sync. Refresh and retry.");this.name="A12Conflict"}}
function arr<T>(v:unknown):T[]{return Array.isArray(v)?v as T[]:[]}
function iso(v:unknown){if(v instanceof Date)return v.toISOString();return typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():""}
function requireOrg(v:string){if(!v||v.length>100||!/^[a-zA-Z0-9_-]+$/.test(v))throw new Error("Invalid workbench organization")}
async function loadInside(q:Query,org:string,now:string,lock=false):Promise<A12State>{
 const [row]=await q<Record<string,unknown>>("SELECT * FROM platform.workbench_a12_state WHERE org_id=$1"+(lock?" FOR SHARE":""),[org]);if(!row)return emptyA12State();
 const revision=Number(row.revision);if(!Number.isSafeInteger(revision)||revision<0)throw Error("Invalid workbench revision");
 const state=emptyA12State();state.revision=revision;state.updatedAt=iso(row.updated_at);state.jobs=arr(row.jobs_json);state.activity=arr(row.activity_json);
 const health=row.health_json as {sources?:unknown;unrouted?:unknown;unroutedMessages?:unknown;acknowledgedUnrouted?:unknown};state.sources=arr(health?.sources);state.unrouted=Number(health?.unrouted??0);state.unroutedMessages=arr(health?.unroutedMessages);state.acknowledgedUnrouted=arr(health?.acknowledgedUnrouted);
 const c=await q<Record<string,unknown>>("SELECT * FROM platform.workbench_sync_cursors WHERE org_id=$1",[org]);
 state.cursors=c.map(r=>({source:r.source as WorkbenchSyncCursor["source"],business:r.business as Business,windowStart:iso(r.window_start),windowEnd:iso(r.window_end),cursorToken:String(r.cursor_token??""),lastSuccessAt:iso(r.last_success_at),lastError:String(r.last_error??""),status:r.status as WorkbenchSyncCursor["status"]}));
 const from=new Date(Date.parse(now)-45*86400000).toISOString();
 // Never silently truncate evidence: fail closed if the retained window exceeds the safety cap.
 const ev=await q<{payload_json:WorkbenchEvidenceEvent}>("SELECT payload_json FROM platform.workbench_evidence_events WHERE org_id=$1 AND occurred_at>=$2 ORDER BY occurred_at,source,business,external_id LIMIT 6001",[org,from]);
 if(ev.length>6000)throw new Error("Workbench evidence cap exceeded; prior state retained.");
 state.evidence=ev.map(r=>r.payload_json);
 const cal=await q<{payload_json:StoredCalendarEvent}>("SELECT payload_json FROM platform.workbench_calendar_events WHERE org_id=$1 ORDER BY business,event_id LIMIT 6001",[org]);
 if(cal.length>6000)throw new Error("Workbench calendar cap exceeded; prior state retained.");
 state.calendar=cal.map(r=>r.payload_json);
 const reviews=await q<{payload_json:WorkbenchReviewItem;status:WorkbenchReviewItem["status"];created_at:Date;updated_at:Date}>("SELECT payload_json,status,created_at,updated_at FROM platform.workbench_review_items WHERE org_id=$1 AND active=true",[org]);
 state.reviews=reviews.map(r=>({...r.payload_json,status:r.status,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)}));
 // Include the retained history even after a confirmed match leaves the active queue.
 const choices=await q<{choice:WorkbenchMatchChoice}>(`SELECT payload_json->'payload'->'matchChoice' AS choice FROM platform.workbench_review_items
    WHERE org_id=$1 AND kind='ambiguous_match' AND status='approved' AND updated_at>=$2
      AND (payload_json->'payload') ? 'matchChoice' ORDER BY updated_at LIMIT 6001`,[org,from]);
 if(choices.length>6000)throw Error("Workbench choice history cap exceeded.");
 state.matchChoices=choices.map(r=>r.choice);
 if(state.matchChoices.some(c=>!c||c.source!=="gmail"||!["emoro","emporo"].includes(c.business)||!c.externalId||!Number.isSafeInteger(c.version)||c.version<1||
  !/^[a-f0-9]{64}$/.test(c.sourceHash)||!/^[a-f0-9]{64}$/.test(c.candidateHash)||(c.jobId!==null&&typeof c.jobId!=="string")))throw Error("Invalid workbench choice history.");
 return state;
}
export async function loadA12State(query:Query,org="oro",now=new Date().toISOString()):Promise<A12State>{
 requireOrg(org);return runQueryTransaction(query,tx=>loadInside(tx,org,now,true));
}
function assertBounds(s:A12State){
 if(s.jobs.length>1000||s.activity.length>500||s.evidence.length>6000||s.calendar.length>6000||s.reviews.length>6000||s.unroutedMessages.length>500||s.acknowledgedUnrouted.length>2000)throw new Error("Workbench snapshot cap exceeded.");
 if(s.evidence.some(e=>!["emoro","emporo"].includes(e.business)||!e.externalId||!Number.isFinite(Date.parse(e.occurredAt))))throw Error("Invalid evidence.");
}
async function lockRevision(q:Query,org:string,expected:number){
 await q("INSERT INTO platform.workbench_a12_state(org_id) VALUES($1) ON CONFLICT DO NOTHING",[org]);
 const [r]=await q<{revision:string|number}>("SELECT revision FROM platform.workbench_a12_state WHERE org_id=$1 FOR UPDATE",[org]);if(!r||Number(r.revision)!==expected)throw new A12Conflict();
}
/** Optimistic CAS: capture evidence and cursor together only after complete reads.
 * Concurrent sync/review never overwrites a newer state. External reads occur
 * outside this transaction. No writes to official job, invoice or booking tables. */
export async function commitA12State(query:Query,expected:number,next:A12State,org="oro"):Promise<A12State>{
 requireOrg(org);assertBounds(next);
 return runQueryTransaction(query,async tx=>{
  await lockRevision(tx,org,expected);
  const now=next.updatedAt;
  const ev=next.evidence.map(e=>{const m=resolvedEvidenceMatch(e,next.jobs,next.matchChoices);return {...e,matchedJobId:m.matchedJobId,matchStatus:m.matchStatus,payloadHash:sha256Hex(canonicalJson(e)),payload:e}});
  if(new Set(ev.map(e=>e.source+":"+e.business+":"+e.externalId)).size!==ev.length)throw new Error("Duplicate evidence.");
  // Message/calendar evidence is immutable by identity. A changed provider payload
  // with the same identity is an anomaly: roll back, never silently replace.
  const collisions=await tx<{n:number}>(`SELECT count(*)::int n FROM platform.workbench_evidence_events p JOIN jsonb_array_elements($2::jsonb) x
    ON p.org_id=$1 AND p.source=x->>'source' AND p.business=x->>'business' AND p.external_id=x->>'externalId'
    WHERE p.payload_hash<>x->>'payloadHash'`,[org,JSON.stringify(ev)]);
  if(Number(collisions[0]?.n)!==0)throw new Error("Evidence identity changed; prior cursor preserved.");
  await tx(`INSERT INTO platform.workbench_evidence_events(org_id,source,business,external_id,thread_id,matched_job_id,match_status,occurred_at,payload_json,payload_hash)
    SELECT $1,x->>'source',x->>'business',x->>'externalId',coalesce(x->>'threadId',''),x->>'matchedJobId',x->>'matchStatus',(x->>'occurredAt')::timestamptz,x->'payload',x->>'payloadHash'
    FROM jsonb_array_elements($2::jsonb) x
    ON CONFLICT(org_id,source,business,external_id) DO UPDATE SET matched_job_id=EXCLUDED.matched_job_id,match_status=EXCLUDED.match_status`,[org,JSON.stringify(ev)]);
  await tx(`INSERT INTO platform.workbench_calendar_events(org_id,business,event_id,state,payload_json,updated_at)
    SELECT $1,x->>'business',x->>'eventId',x->>'state',x,$3::timestamptz FROM jsonb_array_elements($2::jsonb) x
    ON CONFLICT(org_id,business,event_id) DO UPDATE SET state=EXCLUDED.state,payload_json=EXCLUDED.payload_json,updated_at=EXCLUDED.updated_at`,[org,JSON.stringify(next.calendar),now]);
  await tx(`INSERT INTO platform.workbench_sync_cursors(org_id,source,business,window_start,window_end,cursor_token,last_success_at,last_error,status,updated_at)
    SELECT $1,x->>'source',x->>'business',nullif(x->>'windowStart','')::timestamptz,nullif(x->>'windowEnd','')::timestamptz,coalesce(x->>'cursorToken',''),nullif(x->>'lastSuccessAt','')::timestamptz,coalesce(x->>'lastError',''),x->>'status',$3::timestamptz FROM jsonb_array_elements($2::jsonb) x
    ON CONFLICT(org_id,source,business) DO UPDATE SET window_start=EXCLUDED.window_start,window_end=EXCLUDED.window_end,cursor_token=EXCLUDED.cursor_token,last_success_at=EXCLUDED.last_success_at,last_error=EXCLUDED.last_error,status=EXCLUDED.status,updated_at=EXCLUDED.updated_at`,[org,JSON.stringify(next.cursors),now]);
  // Preserve prior staff decisions and historical rows; only newly derived rows
  // are pending. Superseded items are hidden, never auto-deleted or executed.
  await tx("UPDATE platform.workbench_review_items SET active=false WHERE org_id=$1 AND active=true",[org]);
  await tx(`INSERT INTO platform.workbench_review_items(org_id,legal_entity_id,business,idempotency_key,job_id,kind,status,priority,evidence_snapshot_hash,payload_json,active,created_at,updated_at)
    SELECT $1,x->>'business',x->>'business',x->>'idempotencyKey',x->>'jobId',x->>'kind','pending',x->>'priority',x->>'evidenceSnapshotHash',x,true,$3::timestamptz,$3::timestamptz
    FROM jsonb_array_elements($2::jsonb) x
    ON CONFLICT(org_id,business,idempotency_key) DO UPDATE SET active=true`,[org,JSON.stringify(next.reviews),now]);
  await tx("UPDATE platform.workbench_a12_state SET revision=revision+1,jobs_json=$2::jsonb,activity_json=$3::jsonb,health_json=$4::jsonb,updated_at=$5 WHERE org_id=$1",[org,JSON.stringify(next.jobs),JSON.stringify(next.activity),JSON.stringify({sources:next.sources,unrouted:next.unrouted,unroutedMessages:next.unroutedMessages,acknowledgedUnrouted:next.acknowledgedUnrouted}),now]);
  return loadInside(tx,org,now);
 });
}
export async function reviewA12Item(query:Query,input:{revision:number;business:Business;idempotencyKey:string;evidenceSnapshotHash:string;action:"approve"|"dismiss";now?:string},org="oro"):Promise<A12State>{
 requireOrg(org);const now=input.now??new Date().toISOString();
 return runQueryTransaction(query,async tx=>{
  await lockRevision(tx,org,input.revision);
  const state=await loadInside(tx,org,now);
  const item=state.reviews.find(v=>v.business===input.business&&v.idempotencyKey===input.idempotencyKey);
  if(!item||item.status!=="pending"||item.evidenceSnapshotHash!==input.evidenceSnapshotHash)throw new A12Conflict();
  // No approve on stale evidence, ambiguous job binding, closed job or missing job.
  if(input.action==="approve"){
   if(!item.jobId||state.cursors.length!==6||state.cursors.some(c=>c.status!=="healthy"||!c.lastSuccessAt||Date.parse(now)-Date.parse(c.lastSuccessAt)>30*60000)||state.unrouted>0||!state.jobs.some(j=>j.business===item.business&&j.jobId===item.jobId&&!/^(complete|closed|cancelled|canceled|bad debt|refund)/i.test(j.status)))throw new Error("Evidence is not ready for review approval.");
   const stored=state.jobs.find(j=>j.jobId===item.jobId&&j.business===item.business)!;
   const [live]=await tx<{status:string|null;status_raw:string|null;edited_at:string|Date|null}>(isA12ScopedTransaction(tx)?`SELECT status,status_raw,edited_at FROM a12_priv.lock_job_snapshot($2,$1)`:`SELECT status,status_raw,edited_at FROM platform.jobs WHERE notion_id=$1 AND business=$2 AND coalesce(inactive,false)=false FOR SHARE`,[item.jobId,item.business]);
   if(!live||(live.status_raw||live.status||"").trim()!==stored.status.trim()||(stored.updatedAt&&live.edited_at&&iso(live.edited_at)!==stored.updatedAt))throw new A12Conflict();
  }
  const result=await tx<{idempotency_key:string}>("UPDATE platform.workbench_review_items SET status=$4,updated_at=$5 WHERE org_id=$1 AND business=$2 AND idempotency_key=$3 AND active=true AND status='pending' RETURNING idempotency_key",[org,input.business,input.idempotencyKey,input.action==="approve"?"approved":"dismissed",now]);
  if(result.length!==1)throw new A12Conflict();
  await tx("UPDATE platform.workbench_a12_state SET revision=revision+1,updated_at=$2 WHERE org_id=$1",[org,now]);
  return loadInside(tx,org,now);
 });
}

/** An explicit staff decision binds only this workbench evidence, never a real
 * job, payment, booking, Gmail message or business status. Review history is
 * the durable authority; the original evidence payload and hash remain intact. */
export async function chooseA12Match(query:Query,input:{revision:number;business:Business;idempotencyKey:string;evidenceSnapshotHash:string;jobId:string|null;now?:string},org="oro"):Promise<A12State>{
 requireOrg(org);const now=input.now??new Date().toISOString();
 return runQueryTransaction(query,async tx=>{
  await lockRevision(tx,org,input.revision);
  const state=await loadInside(tx,org,now);
  const item=state.reviews.find(i=>i.business===input.business&&i.idempotencyKey===input.idempotencyKey);
  if(!item||item.kind!=="ambiguous_match"||item.evidenceSource!=="gmail"||item.status!=="pending"||item.evidenceSnapshotHash!==input.evidenceSnapshotHash)throw new A12Conflict();
  // Only relevant sources must be current. Calendar and unrelated company mail
  // do not need to be healthy merely to identify the job for this one email.
  const fresh=matchChoiceSourcesFresh(state.cursors,input.business,now);
  if(!fresh)throw new A12Conflict();
  const event=state.evidence.find(e=>e.source==="gmail"&&e.business===input.business&&e.externalId===item.payload.externalId);
  if(!event)throw new A12Conflict();
  const match=resolvedEvidenceMatch(event,state.jobs,state.matchChoices);
  if(match.payloadHash!==item.evidenceSnapshotHash||match.choiceState==="selected"||match.choiceState==="none"||
    (match.matchStatus!=="ambiguous_manual"&&match.matchStatus!=="unmatched")||item.draftVersion!==(match.choiceVersion??0)+1)throw new A12Conflict();
  if(input.jobId!==null){
   const stored=Array.isArray(item.payload.candidateJobIds)?item.payload.candidateJobIds:[];
   const candidates=state.jobs.filter(j=>j.business===input.business&&j.jobId===input.jobId);
   if(candidates.length!==1||!isActiveJob(candidates[0]!)||!stored.includes(input.jobId)||!match.candidateJobIds.includes(input.jobId))throw new A12Conflict();
   const selected=candidates[0]!;
   const live=await tx<{notion_id:string;business:string;status:string|null;status_raw:string|null;edited_at:Date|string|null;address:string|null;work_order_number:string|null;email_thread_id:string|null}>(isA12ScopedTransaction(tx)?`SELECT notion_id,business,status,status_raw,edited_at,address,work_order_number,email_thread_id FROM a12_priv.lock_job_snapshot($2,$1)`:`SELECT notion_id,business,status,status_raw,edited_at,address,work_order_number,email_thread_id FROM platform.jobs
      WHERE notion_id=$1 AND business=$2 AND coalesce(inactive,false)=false FOR SHARE`,[input.jobId,input.business]);
   if(live.length!==1||(live[0]!.status_raw||live[0]!.status||"").trim()!==selected.status.trim()||
    (live[0]!.address??"")!==selected.address||(live[0]!.work_order_number??"")!==(selected.workOrderNumber??"")||(live[0]!.email_thread_id??"")!==(selected.emailThreadId??"")||
    (selected.updatedAt&&live[0]!.edited_at&&iso(live[0]!.edited_at)!==selected.updatedAt))throw new A12Conflict();
  }
  const choice:WorkbenchMatchChoice={source:"gmail",business:input.business,externalId:event.externalId,sourceHash:matchChoiceSourceHash(event),candidateHash:matchChoiceCandidatesHash(event,state.jobs),jobId:input.jobId,version:item.draftVersion,confirmedAt:now};
  const actual=resolvedEvidenceMatch(event,state.jobs,[...state.matchChoices,choice]);
  if(actual.choiceState!==(input.jobId===null?"none":"selected"))throw new A12Conflict();
  const evidence=await tx<{external_id:string}>(`UPDATE platform.workbench_evidence_events SET matched_job_id=$5,match_status=$6
    WHERE org_id=$1 AND business=$2 AND source='gmail' AND external_id=$3 AND payload_hash=$4 RETURNING external_id`,[org,input.business,event.externalId,choice.sourceHash,actual.matchedJobId,actual.matchStatus]);
  if(evidence.length!==1)throw new A12Conflict();
  const saved=await tx<{idempotency_key:string}>(`UPDATE platform.workbench_review_items SET status='approved',payload_json=jsonb_set(payload_json,'{payload,matchChoice}',$4::jsonb,true),updated_at=$5
    WHERE org_id=$1 AND business=$2 AND idempotency_key=$3 AND active=true AND status='pending' RETURNING idempotency_key`,[org,input.business,input.idempotencyKey,JSON.stringify(choice),now]);
  if(saved.length!==1)throw new A12Conflict();
  await tx("UPDATE platform.workbench_a12_state SET revision=revision+1,updated_at=$2 WHERE org_id=$1",[org,now]);
  return loadInside(tx,org,now);
 });
}

/** Undo a workbench-only association without erasing its original decision.
 * Reopen into the same review queue with a new draft version. */
export async function reopenA12Match(query:Query,input:{revision:number;business:Business;idempotencyKey:string;evidenceSnapshotHash:string;now?:string},org="oro"):Promise<A12State>{
 requireOrg(org);const now=input.now??new Date().toISOString();
 return runQueryTransaction(query,async tx=>{
   await lockRevision(tx,org,input.revision);
   const state=await loadInside(tx,org,now);
   const item=state.reviews.find(i=>i.business===input.business&&i.idempotencyKey===input.idempotencyKey);
   if(!item||item.kind!=="ambiguous_match"||item.status!=="approved"||item.evidenceSnapshotHash!==input.evidenceSnapshotHash)throw new A12Conflict();
   const choice=item.payload.matchChoice as WorkbenchMatchChoice|undefined;
   const event=state.evidence.find(e=>e.source==="gmail"&&e.business===input.business&&e.externalId===choice?.externalId);
   if(!choice||!event||choice.reopenedAt||choice.business!==input.business||choice.sourceHash!==matchChoiceSourceHash(event))throw new A12Conflict();
   const current=resolvedEvidenceMatch(event,state.jobs,state.matchChoices);
   if((current.choiceState!=="selected"&&current.choiceState!=="none")||current.choiceVersion!==choice.version)throw new A12Conflict();
   const saved=await tx<{idempotency_key:string}>(`UPDATE platform.workbench_review_items SET active=false,payload_json=jsonb_set(payload_json,'{payload,matchChoice,reopenedAt}',to_jsonb($4::text),true),updated_at=$4::timestamptz
       WHERE org_id=$1 AND business=$2 AND idempotency_key=$3 AND active=true AND status='approved' RETURNING idempotency_key`,[org,input.business,input.idempotencyKey,now]);
   if(saved.length!==1)throw new A12Conflict();
   const reopened={...choice,reopenedAt:now};
   const choices=state.matchChoices.map(c=>c.business===choice.business&&c.externalId===choice.externalId&&c.source===choice.source&&c.version===choice.version?reopened:c);
   const reopenedMatch=resolvedEvidenceMatch(event,state.jobs,choices);
   const next=reconcileWorkbenchEvidence({jobs:state.jobs,evidence:[event],calendarEvents:[],cursors:state.cursors,choices,now}).reviewItems.find(i=>i.kind==="ambiguous_match");
   if(reopenedMatch.choiceState!=="changed"||!next||next.draftVersion!==choice.version+1)throw new A12Conflict();
   const evidence=await tx<{external_id:string}>(`UPDATE platform.workbench_evidence_events SET matched_job_id=NULL,match_status='ambiguous_manual' WHERE org_id=$1 AND business=$2 AND source='gmail' AND external_id=$3 AND payload_hash=$4 RETURNING external_id`,[org,input.business,event.externalId,choice.sourceHash]);
   if(evidence.length!==1)throw new A12Conflict();
   const inserted=await tx<{idempotency_key:string}>(`INSERT INTO platform.workbench_review_items(org_id,legal_entity_id,business,idempotency_key,job_id,kind,status,priority,evidence_snapshot_hash,payload_json,active,created_at,updated_at)
      VALUES($1,$2,$2,$3,NULL,'ambiguous_match','pending',$4,$5,$6::jsonb,true,$7,$7) ON CONFLICT DO NOTHING RETURNING idempotency_key`,[org,input.business,next.idempotencyKey,next.priority,next.evidenceSnapshotHash,JSON.stringify(next),now]);
   if(inserted.length!==1)throw new A12Conflict();
   await tx("UPDATE platform.workbench_a12_state SET revision=revision+1,updated_at=$2 WHERE org_id=$1",[org,now]);
   return loadInside(tx,org,now);
 });
}

export async function acknowledgeA12Unrouted(query:Query,input:{revision:number;messageId:string;now?:string},org="oro"):Promise<A12State>{
 requireOrg(org);const now=input.now??new Date().toISOString();
 return runQueryTransaction(query,async tx=>{
  await lockRevision(tx,org,input.revision);
  const s=await loadInside(tx,org,now);
  if(!s.unroutedMessages.some(m=>m.id===input.messageId))throw new A12Conflict();
  const unresolved=s.unroutedMessages.filter(m=>m.id!==input.messageId);
  const ack=[...s.acknowledgedUnrouted,{id:input.messageId,at:now}];
  if(ack.length>2000)throw Error("Unrouted acknowledgement capacity reached.");
  await tx("UPDATE platform.workbench_a12_state SET revision=revision+1,updated_at=$2,health_json=$3::jsonb WHERE org_id=$1",[org,now,JSON.stringify({sources:s.sources,unrouted:unresolved.length,unroutedMessages:unresolved,acknowledgedUnrouted:ack})]);
  return loadInside(tx,org,now);
 });
}
